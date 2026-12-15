import {
  addDays,
  localDate,
  occurrences,
  type PostDetail,
  type PostTargetStatus,
  SERIES_HORIZON_DAYS,
} from '@crmsociais/shared';
import { Injectable, Logger } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { tenantContext } from '../../common/tenant/tenant-context';
import { Prisma } from '../../generated/prisma/client';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { startOccurrenceApproval } from '../approvals/approval-store';
import { AuditService } from '../audit/audit.service';
import { DispatchService, type PreparedToDiscard } from './dispatch.service';
import { postNotFound, seriesNotFound } from './posts.errors';
import { PostsService, type SeriesMaterializer } from './posts.service';
import {
  createFromContent,
  dateValue,
  type PostContent,
  readContent,
  replaceTemplateContent,
} from './series-store';

/** LOP-03.3, LOP-03.4: ocorrência que ainda não saiu (todos os destinos nestes estados). */
const NOT_SENT: ReadonlySet<PostTargetStatus> = new Set(['DRAFT', 'SCHEDULED', 'ON_HOLD', 'CANCELED']);
const CANCELABLE: PostTargetStatus[] = ['DRAFT', 'SCHEDULED', 'ON_HOLD'];

const WRITE_TX = { maxWait: 5_000, timeout: 60_000 };
/** Transação de uma ocorrência: cria e agenda (as regras da rede contam o limite diário no banco). */
const OCCURRENCE_TX = { maxWait: 10_000, timeout: 15_000 };

/** A série mudou (encerrada ou modelo trocado) no meio da materialização: quem mudou materializa. */
class StaleSeries extends Error {}

interface LockedSeries {
  id: string;
  template_post_id: string;
  weekdays: number[];
  minute_of_day: number;
  starts_on: string;
  until_on: string | null;
  materialized_until: string;
  ended_at: Date | null;
  created_by: string;
}

export interface MaterializeResult {
  scheduled: number;
  drafts: number;
}

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/**
 * Séries de repetição semanal (spec 06, seção 3.4): materializar as ocorrências, "esta e as
 * próximas" e encerrar. O RLS limita tudo à sub-conta; o `locationId` nos filtros é a segunda
 * barreira. A unicidade (`series_id`, `series_occurrence`) no banco impede ocorrência duplicada com
 * api, worker e scheduler ao mesmo tempo (LOP-NF3).
 */
@Injectable()
export class SeriesService implements SeriesMaterializer {
  private readonly logger = new Logger(SeriesService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly posts: PostsService,
    private readonly dispatch: DispatchService,
    private readonly audit: AuditService,
  ) {
    posts.useSeriesMaterializer(this);
  }

  /**
   * LOP-02.2, LOP-02.4: cria as ocorrências futuras que faltam até hoje + 56 dias (sem passar da
   * data final), cada uma numa transação curta, e avança `materialized_until`. Sem transação longa
   * (o pool não aguenta pedidos simultâneos): a unicidade (`series_id`, `series_occurrence`) garante
   * LOP-NF3 (P2002 = já existe). Cada ocorrência confere, com a série travada em `FOR SHARE`, que
   * ela segue ativa e com o mesmo modelo; se "esta e as próximas" ou "encerrar" passou no meio, esta
   * rodada para sem mexer no horizonte (quem mudou materializa de novo). O autor é quem criou a
   * série; a permissão foi conferida ao criá-la.
   */
  async materialize(locationId: string, seriesId: string, now = new Date()): Promise<MaterializeResult> {
    const result: MaterializeResult = { scheduled: 0, drafts: 0 };
    const plan = await this.prisma.tenantTransaction(async (tx) => {
      const series = await readSeries(tx, locationId, seriesId);
      if (!series || series.ended_at) return undefined;
      const { timezone } = await tx.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      const horizon = addDays(localDate(now, timezone), SERIES_HORIZON_DAYS);
      const last = series.until_on !== null && series.until_on < horizon ? series.until_on : horizon;
      const from = addDays(series.materialized_until, 1);
      if (from > last) return undefined;

      const due = occurrences(
        { weekdays: series.weekdays, until: series.until_on },
        series.starts_on,
        series.minute_of_day,
        from,
        last,
        timezone,
      ).filter((at) => at.getTime() > now.getTime());

      // LOP-03.5: uma ocorrência apagada ou cancelada sozinha guarda o instante e não volta.
      const taken = new Set(
        (
          await tx.post.findMany({
            where: { locationId, seriesId, seriesOccurrence: { in: due } },
            select: { seriesOccurrence: true },
          })
        ).map((p) => p.seriesOccurrence!.getTime()),
      );
      const missing = due.filter((at) => !taken.has(at.getTime()));
      const template = await tx.post.findFirstOrThrow({
        where: { id: series.template_post_id, locationId },
        select: { version: true },
      });
      const content = missing.length > 0 ? await readContent(tx, locationId, series.template_post_id) : null;
      return { series, last, missing, content, version: template.version };
    });
    if (!plan) return result;

    const { series, last, missing, content, version } = plan;
    for (const at of content ? missing : []) {
      const outcome = await this.createOccurrence(locationId, series, content!, version, at);
      if (outcome === 'STALE') return result;
      if (outcome === 'SCHEDULED') result.scheduled += 1;
      else if (outcome === 'DRAFT') result.drafts += 1;
    }

    // Nunca recua por corrida (GREATEST) e só vale se a série segue com o mesmo modelo.
    await this.prisma.tenantTransaction(
      (tx) => tx.$executeRaw`
        UPDATE post_series s
        SET materialized_until = GREATEST(s.materialized_until, ${last}::date), updated_at = now()
        FROM posts t
        WHERE s.id = ${seriesId}::uuid AND s.location_id = ${locationId}::uuid AND s.ended_at IS NULL
          AND t.id = s.template_post_id AND t.location_id = s.location_id AND t.version = ${version}`,
    );
    return result;
  }

  /**
   * "Esta e as próximas" (LOP-03.2, LOP-03.4): o conteúdo da ocorrência vai para o modelo, as
   * seguintes que não saíram são apagadas e o horizonte volta ao dia dela; depois do commit, a
   * materialização recria as seguintes com o conteúdo novo.
   */
  async update(locationId: string, seriesId: string, fromPostId: string): Promise<PostDetail> {
    const discards = await this.prisma.tenantTransaction(async (tx) => {
      const { series, from, timezone } = await this.lockFrom(tx, locationId, seriesId, fromPostId);
      const content = await readContent(tx, locationId, from.id);
      await replaceTemplateContent(
        tx,
        locationId,
        series.template_post_id,
        content,
        tenantContext.get().userId,
      );
      const { discards, removed } = await this.dropFollowing(tx, locationId, seriesId, from.seriesOccurrence);
      // Recua de propósito: a materialização recria as seguintes apagadas, com o conteúdo novo.
      await tx.postSeries.update({
        where: { id: seriesId },
        data: { materializedUntil: dateValue(localDate(from.seriesOccurrence, timezone)) },
      });
      await this.audit.record(
        {
          action: 'post.updated',
          entity: 'post',
          entityId: from.id,
          data: { series: 'updated', seriesId, removed },
        },
        tx,
      );
      return discards;
    }, WRITE_TX);
    await this.dispatch.discard(discards);
    try {
      await this.materialize(locationId, seriesId);
    } catch (error) {
      // A varredura do scheduler completa.
      this.logger.warn(
        { locationId, seriesId, err: (error as Error).name },
        'materialização da série falhou',
      );
    }
    return this.posts.get(locationId, fromPostId);
  }

  /**
   * Encerrar (LOP-03.3, LOP-03.4): a série termina no dia da ocorrência escolhida; as seguintes que
   * não saíram são apagadas. O modelo continua no banco, oculto e sem efeito.
   */
  async end(locationId: string, seriesId: string, fromPostId: string): Promise<PostDetail> {
    const discards = await this.prisma.tenantTransaction(async (tx) => {
      const { series, from, timezone } = await this.lockFrom(tx, locationId, seriesId, fromPostId);
      const { discards, removed } = await this.dropFollowing(tx, locationId, seriesId, from.seriesOccurrence);
      await tx.postSeries.update({
        where: { id: seriesId },
        data: {
          endedAt: series.ended_at ?? new Date(),
          // CHECK `until_on >= starts_on`: com o fuso da sub-conta mudado, o dia local da ocorrência
          // pode cair antes do primeiro dia.
          untilOn: dateValue(maxDay(series.starts_on, localDate(from.seriesOccurrence, timezone))),
        },
      });
      await this.audit.record(
        {
          action: 'post.updated',
          entity: 'post',
          entityId: from.id,
          data: { series: 'ended', seriesId, removed },
        },
        tx,
      );
      return discards;
    }, WRITE_TX);
    await this.dispatch.discard(discards);
    return this.posts.get(locationId, fromPostId);
  }

  /** Série travada e a ocorrência de partida (da série, não apagada, não modelo). */
  private async lockFrom(tx: TenantTx, locationId: string, seriesId: string, fromPostId: string) {
    const series = await lockSeries(tx, locationId, seriesId);
    if (!series) throw seriesNotFound();
    const from = await tx.post.findFirst({
      where: { id: fromPostId, locationId, seriesId, deletedAt: null, isSeriesTemplate: false },
      select: { id: true, seriesOccurrence: true },
    });
    if (!from?.seriesOccurrence) throw postNotFound();
    const { timezone } = await tx.location.findFirstOrThrow({
      where: { id: locationId },
      select: { timezone: true },
    });
    return { series, from: { id: from.id, seriesOccurrence: from.seriesOccurrence }, timezone };
  }

  /**
   * Apaga (lógico) as ocorrências depois de `after` e ainda no futuro cujos destinos não saíram, como
   * `remove`: cancela os destinos vivos e descarta o preparado depois do commit. Elas perdem o
   * instante da série, para a materialização poder recriá-las (as apagadas sozinhas o guardam,
   * LOP-03.5). Ficam como estão: as já vencidas (a materialização não as recriaria) e as canceladas
   * sozinhas (todos os destinos `CANCELED`: guardam o instante e não voltam). A trava segue a ordem
   * por id, como a de `holds.service` (sem deadlock).
   */
  private async dropFollowing(
    tx: TenantTx,
    locationId: string,
    seriesId: string,
    after: Date,
  ): Promise<{ discards: PreparedToDiscard[]; removed: number }> {
    const now = new Date();
    const candidates = await tx.post.findMany({
      where: {
        locationId,
        seriesId,
        isSeriesTemplate: false,
        deletedAt: null,
        seriesOccurrence: { gt: after > now ? after : now },
      },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    const discards: PreparedToDiscard[] = [];
    let removed = 0;
    for (const { id } of candidates) {
      // A ordem de `lockPost`: o post e depois os destinos (o dispatcher espera esta trava).
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM posts
        WHERE id = ${id}::uuid AND location_id = ${locationId}::uuid AND deleted_at IS NULL
        FOR UPDATE`;
      if (rows.length === 0) continue;
      const targets = await tx.$queryRaw<{ id: string; status: PostTargetStatus }[]>`
        SELECT id, status::text AS status FROM post_targets WHERE post_id = ${id}::uuid FOR UPDATE`;
      if (!targets.every((t) => NOT_SENT.has(t.status))) continue;
      if (targets.length > 0 && targets.every((t) => t.status === 'CANCELED')) continue;
      await tx.postTarget.updateMany({
        where: { postId: id, locationId, status: { in: CANCELABLE } },
        data: { status: 'CANCELED', statusChangedAt: now },
      });
      await tx.post.update({ where: { id }, data: { deletedAt: now, seriesOccurrence: null } });
      await this.audit.record(
        {
          action: 'post.deleted',
          entity: 'post',
          entityId: id,
          data: { seriesId, targets: targets.map((t) => ({ id: t.id, status: t.status })) },
        },
        tx,
      );
      discards.push(...(await this.dispatch.takePrepared(tx, id)));
      removed += 1;
    }
    return { discards, removed };
  }

  /**
   * Uma ocorrência: cria e agenda na mesma transação. Erro de domínio no agendamento desfaz tudo e
   * cria o rascunho com o dia pretendido noutra (LOP-02.4); erro inesperado não deixa nada (a
   * próxima rodada tenta de novo).
   */
  private async createOccurrence(
    locationId: string,
    series: LockedSeries,
    content: PostContent,
    version: number,
    at: Date,
  ): Promise<'SCHEDULED' | 'DRAFT' | 'EXISTS' | 'STALE'> {
    const create = async (tx: TenantTx) => {
      await guardSeries(tx, locationId, series.id, version);
      const id = await createFromContent(tx, locationId, content, {
        createdBy: series.created_by,
        seriesId: series.id,
        seriesOccurrence: at,
        plannedAt: at,
      });
      await this.audit.record(
        {
          action: 'post.created',
          entity: 'post',
          entityId: id,
          data: { seriesId: series.id, occurrence: at.toISOString(), targets: content.targets.length },
          system: true,
        },
        tx,
      );
      // Spec 08: com aprovação exigida, a ocorrência nasce na primeira etapa (não fica retida em
      // silêncio no envio).
      await startOccurrenceApproval(tx, this.audit, locationId, id);
      return id;
    };
    try {
      try {
        const afterCommit = await this.prisma.tenantTransaction(async (tx) => {
          const id = await create(tx);
          return this.posts.scheduleWithin(tx, locationId, id, at);
        }, OCCURRENCE_TX);
        await afterCommit();
        return 'SCHEDULED';
      } catch (error) {
        if (!(error instanceof DomainException)) throw error;
      }
      await this.prisma.tenantTransaction(create, OCCURRENCE_TX);
      return 'DRAFT';
    } catch (error) {
      // LOP-NF3: outra materialização criou esta ocorrência antes.
      if (isUniqueViolation(error)) return 'EXISTS';
      if (error instanceof StaleSeries) return 'STALE';
      throw error;
    }
  }
}

const maxDay = (a: string, b: string) => (a > b ? a : b);

/**
 * Trava a série em `FOR SHARE` (materializações em paralelo não se bloqueiam; "esta e as próximas"
 * e "encerrar" esperam) e confere que ela segue ativa e com o modelo na versão lida.
 */
async function guardSeries(tx: TenantTx, locationId: string, seriesId: string, version: number) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT s.id FROM post_series s
    JOIN posts t ON t.id = s.template_post_id AND t.location_id = s.location_id
    WHERE s.id = ${seriesId}::uuid AND s.location_id = ${locationId}::uuid AND s.ended_at IS NULL
      AND t.version = ${version}
    FOR SHARE OF s`;
  if (rows.length === 0) throw new StaleSeries();
}

/** Lê a série da sub-conta, sem trava (ou `undefined` se não existir para ela). */
async function readSeries(
  tx: TenantTx,
  locationId: string,
  seriesId: string,
): Promise<LockedSeries | undefined> {
  const [series] = await tx.$queryRaw<LockedSeries[]>`
    SELECT id, template_post_id, weekdays::int[] AS weekdays, minute_of_day::int AS minute_of_day,
           starts_on::text AS starts_on, until_on::text AS until_on,
           materialized_until::text AS materialized_until, ended_at, created_by
    FROM post_series
    WHERE id = ${seriesId}::uuid AND location_id = ${locationId}::uuid`;
  return series;
}

/**
 * Trava a série da sub-conta (`FOR NO KEY UPDATE`, compatível com a FK das ocorrências) para
 * "esta e as próximas" e "encerrar" (ou `undefined` se não existir para ela).
 */
async function lockSeries(
  tx: TenantTx,
  locationId: string,
  seriesId: string,
): Promise<LockedSeries | undefined> {
  const [series] = await tx.$queryRaw<LockedSeries[]>`
    SELECT id, template_post_id, weekdays::int[] AS weekdays, minute_of_day::int AS minute_of_day,
           starts_on::text AS starts_on, until_on::text AS until_on,
           materialized_until::text AS materialized_until, ended_at, created_by
    FROM post_series
    WHERE id = ${seriesId}::uuid AND location_id = ${locationId}::uuid
    FOR NO KEY UPDATE`;
  return series;
}
