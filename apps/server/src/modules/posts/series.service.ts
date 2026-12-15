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

/** A materialização roda várias transações curtas sob a trava da série: prazo largo (LOP-NF2). */
const MATERIALIZE_TX = { maxWait: 10_000, timeout: 120_000 };
const WRITE_TX = { maxWait: 5_000, timeout: 60_000 };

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
   * data final), cada uma na sua transação, e grava `materialized_until`. A trava da série
   * (`FOR NO KEY UPDATE`, compatível com a FK das ocorrências) serializa materializar, editar e
   * encerrar. O autor é quem criou a série; a permissão foi conferida ao criá-la.
   */
  materialize(locationId: string, seriesId: string, now = new Date()): Promise<MaterializeResult> {
    return this.prisma.tenantTransaction(async (lockTx) => {
      const result: MaterializeResult = { scheduled: 0, drafts: 0 };
      const series = await lockSeries(lockTx, locationId, seriesId);
      if (!series || series.ended_at) return result;

      const { timezone } = await lockTx.location.findFirstOrThrow({
        where: { id: locationId },
        select: { timezone: true },
      });
      const horizon = addDays(localDate(now, timezone), SERIES_HORIZON_DAYS);
      const last = series.until_on !== null && series.until_on < horizon ? series.until_on : horizon;
      const from = addDays(series.materialized_until, 1);
      if (from > last) return result;

      const due = occurrences(
        { weekdays: series.weekdays, until: series.until_on },
        series.starts_on,
        series.minute_of_day,
        from,
        last,
        timezone,
      ).filter((at) => at.getTime() > now.getTime());

      // LOP-03.5: uma ocorrência apagada sozinha guarda o instante e não volta (as apagadas pela
      // série perdem o instante; ver `dropFollowing`).
      const taken = new Set(
        (
          await lockTx.post.findMany({
            where: { locationId, seriesId, seriesOccurrence: { in: due } },
            select: { seriesOccurrence: true },
          })
        ).map((p) => p.seriesOccurrence!.getTime()),
      );
      const missing = due.filter((at) => !taken.has(at.getTime()));
      if (missing.length > 0) {
        const content = await readContent(lockTx, locationId, series.template_post_id);
        for (const at of missing) {
          const outcome = await this.createOccurrence(locationId, series, content, at);
          if (outcome === 'SCHEDULED') result.scheduled += 1;
          else if (outcome === 'DRAFT') result.drafts += 1;
        }
      }

      await lockTx.postSeries.update({
        where: { id: seriesId },
        data: { materializedUntil: dateValue(last) },
      });
      return result;
    }, MATERIALIZE_TX);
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
          untilOn: dateValue(localDate(from.seriesOccurrence, timezone)),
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
   * Apaga (lógico) as ocorrências depois de `after` cujos destinos não saíram, como `remove`:
   * cancela os destinos vivos e descarta o preparado depois do commit. Elas perdem o instante da
   * série, para a materialização poder recriá-las (as apagadas sozinhas o guardam, LOP-03.5).
   */
  private async dropFollowing(
    tx: TenantTx,
    locationId: string,
    seriesId: string,
    after: Date,
  ): Promise<{ discards: PreparedToDiscard[]; removed: number }> {
    const candidates = await tx.post.findMany({
      where: {
        locationId,
        seriesId,
        isSeriesTemplate: false,
        deletedAt: null,
        seriesOccurrence: { gt: after },
      },
      orderBy: { seriesOccurrence: 'asc' },
      select: { id: true },
    });
    const discards: PreparedToDiscard[] = [];
    let removed = 0;
    const now = new Date();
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
   * Uma ocorrência: cria o rascunho (com o dia pretendido) numa transação e tenta agendar na
   * seguinte; erro de domínio no agendamento deixa o rascunho para corrigir (LOP-02.4).
   */
  private async createOccurrence(
    locationId: string,
    series: LockedSeries,
    content: PostContent,
    at: Date,
  ): Promise<'SCHEDULED' | 'DRAFT' | 'EXISTS'> {
    let postId: string;
    try {
      postId = await this.prisma.tenantTransaction(async (tx) => {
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
        return id;
      });
    } catch (error) {
      // LOP-NF3: outra materialização criou esta ocorrência antes.
      if (isUniqueViolation(error)) return 'EXISTS';
      throw error;
    }
    try {
      await this.posts.applySchedule(locationId, postId, { at: at.toISOString() });
      return 'SCHEDULED';
    } catch (error) {
      if (error instanceof DomainException) return 'DRAFT';
      throw error;
    }
  }
}

/** Trava a série da sub-conta (ou `undefined` se não existir para ela). */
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
