import {
  type AgencyRole,
  type GrantCandidate,
  type GrantCandidates,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { HttpStatus, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { DomainException } from '../../common/filters/domain-exception.filter';
import { SecretCipher } from '../../common/security/secret-cipher';
import { tenantContext } from '../../common/tenant/tenant-context';
import type { Env } from '../../config/env';
import { ENV } from '../../config/env.module';
import type { Prisma } from '../../generated/prisma/client';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import { AuditService } from '../audit/audit.service';
import { ACCOUNT_DTO_SELECT, toAccountDto } from './account-dto';
import { AccountStatusListener } from './account-status-listener';
import { type PendingCandidate, openCandidates } from './pending-candidates';
import { MailQueue } from '../users/mail-queue';
import { HISTORY_PAGE_JOB, HistoryQueue, historyStepJobId } from '../history/history-queue';
import { createHistoryImport, hasActiveImport, oldestOwnerId } from '../history/history-store';
import { HISTORY_IMPORT_MONTHS_DEFAULT } from '@crmsociais/shared';
import { inviteInvalid } from './connections.errors';
import { SocialAuthQueue, accountAvatarKey } from './social-auth-queue';

/**
 * Quem seleciona: o usuário que iniciou o fluxo ou o convite de origem (CON-10.2, CON-11.3).
 * Sem papel (retorno da reconexão, convite), o nome de outra sub-conta nunca aparece.
 */
export type SelectionActor = { userId: string; agencyRole?: AgencyRole } | { inviteId: string };

const isInvite = (actor: SelectionActor): actor is { inviteId: string } => 'inviteId' in actor;

/** Grant lido sob bloqueio, com o que a confirmação usa. */
type LockedGrant = Prisma.SocialGrantGetPayload<object>;

const notFound = () => new NotFoundException();

const loadGrant = (tx: TenantTx, locationId: string, grantId: string) =>
  tx.socialGrant.findFirst({ where: { id: grantId, locationId, status: 'PENDING' } });

/**
 * Seleção e confirmação das contas de um grant `PENDING` (design, Regra 3 e disponibilidade),
 * por um usuário da sub-conta ou pela página pública do convite.
 */
@Injectable()
export class SelectionService {
  private readonly logger = new Logger(SelectionService.name);

  constructor(
    private readonly prisma: AppPrismaService,
    private readonly storage: StorageAdapter,
    private readonly cipher: SecretCipher,
    private readonly audit: AuditService,
    private readonly queue: SocialAuthQueue,
    private readonly mailQueue: MailQueue,
    private readonly statusListener: AccountStatusListener,
    private readonly historyQueue: HistoryQueue,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** CON-01.2, CON-01.4, CON-01.8, CON-11.3: a lista de seleção, recalculada a cada pedido. */
  async candidates(locationId: string, actor: SelectionActor, grantId: string): Promise<GrantCandidates> {
    const grant = await this.prisma.tenantTransaction(async (tx) => {
      const found = await this.lockGrant(tx, locationId, grantId, actor);
      return { grant: found, expired: this.isExpired(found) };
    });
    if (grant.expired) {
      await this.discard(grant.grant);
      throw this.grantExpired();
    }
    const ok = grant.grant;
    const pending = this.pendingOf(ok);
    const db = this.prisma.db;
    const claims = await db.socialAccountClaim.findMany({
      where: {
        agencyId: tenantContext.get().agencyId!,
        externalId: { in: pending.map((c) => c.externalId) },
      },
    });
    const here = await db.socialAccount.findMany({
      where: {
        locationId,
        status: { not: 'DISCONNECTED' },
        externalId: { in: pending.map((c) => c.externalId) },
      },
      select: { platform: true, externalId: true },
    });
    const names = await this.visibleLocationNames(
      actor,
      claims.map((c) => c.locationId),
    );
    const media = this.env.MEDIA_PUBLIC_URL.replace(/\/+$/, '');
    const candidates = pending.map<GrantCandidate>((c) => {
      const claim = claims.find((x) => x.platform === c.platform && x.externalId === c.externalId);
      const base = {
        externalId: c.externalId,
        platform: c.platform,
        type: c.type,
        name: c.name,
        username: c.username,
        pictureUrl: c.pictureKey ? `${media}/${c.pictureKey}` : null,
      };
      if (c.ineligibleReason)
        return { ...base, availability: 'NOT_SUPPORTED', reasonLabel: c.ineligibleReason };
      if (claim && claim.locationId !== locationId) {
        const locationName = names.get(claim.locationId);
        return {
          ...base,
          availability: 'CONNECTED_ELSEWHERE',
          ...(locationName && { elsewhereLocationName: locationName }),
        };
      }
      if (here.some((x) => x.platform === c.platform && x.externalId === c.externalId)) {
        return { ...base, availability: 'CONNECTED_HERE' };
      }
      return { ...base, availability: 'AVAILABLE' };
    });
    return { provider: ok.authProvider, expiresAt: ok.pendingExpiresAt!.toISOString(), candidates };
  }

  /** CON-01.5: cancelar a seleção descarta o grant e as fotos, sem revogar nada na rede. */
  async cancel(locationId: string, actor: SelectionActor, grantId: string): Promise<void> {
    const grant = await this.prisma.tenantTransaction(async (tx) => {
      const found = await this.lockGrant(tx, locationId, grantId, actor);
      await tx.socialGrant.delete({ where: { id: found.id } });
      return found;
    });
    await this.deletePictures(this.pendingOf(grant));
  }

  /** CON-01.3 e seguintes: cria ou atualiza as contas escolhidas, numa transação só. */
  async confirm(
    locationId: string,
    actor: SelectionActor,
    grantId: string,
    externalIds: string[],
  ): Promise<SocialAccountDto[]> {
    return this.dtos(await this.apply(locationId, actor, grantId, externalIds));
  }

  /**
   * Reconexão (Regra 2, passo 7): grava o grant pendente e roda a Regra 3 na mesma transação,
   * sem tela de seleção. Uma falha não deixa nada gravado. Devolve o id da conta.
   */
  async reconnect(
    locationId: string,
    actor: SelectionActor,
    grantId: string,
    externalId: string,
    savePending: (tx: TenantTx) => Promise<void>,
  ): Promise<string> {
    const [accountId] = await this.apply(locationId, actor, grantId, [externalId], savePending);
    return accountId!;
  }

  private async apply(
    locationId: string,
    actor: SelectionActor,
    grantId: string,
    externalIds: string[],
    before?: (tx: TenantTx) => Promise<void>,
  ): Promise<string[]> {
    const outcome = await this.prisma.tenantTransaction(async (tx) => {
      await before?.(tx);
      return this.confirmInTx(tx, locationId, actor, grantId, externalIds);
    });
    if (outcome.kind === 'expired') {
      await this.discard(outcome.grant);
      throw this.grantExpired();
    }
    const { accountIds, chosen, pending, historyImports } = outcome;
    await this.kickHistoryImports(locationId, historyImports);
    if (isInvite(actor)) await this.notifyInviteCreator(locationId, actor.inviteId, grantId, accountIds);
    await this.copyPictures(locationId, chosen, accountIds);
    // As fotos que ninguém escolheu não servem mais.
    await this.deletePictures(pending.filter((c) => !externalIds.includes(c.externalId)));
    return accountIds;
  }

  private async confirmInTx(
    tx: TenantTx,
    locationId: string,
    actor: SelectionActor,
    grantId: string,
    externalIds: string[],
  ) {
    const grant = await this.lockGrant(tx, locationId, grantId, actor);
    // CON-01.8: não dá para apagar aqui, a exceção desfaria a transação; quem chamou apaga.
    if (this.isExpired(grant)) return { kind: 'expired', grant } as const;
    // Passo 3: o convite revogado ou vencido no meio do fluxo não grava nada (CON-10.5).
    if (isInvite(actor)) await this.assertInviteUsable(tx, locationId, actor.inviteId);
    const pending = this.pendingOf(grant);
    const chosen = externalIds.map((id) => {
      const candidate = pending.find((c) => c.externalId === id);
      if (!candidate)
        throw new DomainException(
          'VALIDATION_ERROR',
          'Conta fora da lista de seleção',
          HttpStatus.BAD_REQUEST,
        );
      if (candidate.ineligibleReason) {
        throw new DomainException(
          'ACCOUNT_TYPE_NOT_SUPPORTED',
          candidate.ineligibleReason,
          HttpStatus.UNPROCESSABLE_ENTITY,
        );
      }
      return candidate;
    });

    const agencyId = tenantContext.get().agencyId!;
    const claims = await tx.socialAccountClaim.findMany({
      where: { agencyId, OR: chosen.map((c) => ({ platform: c.platform, externalId: c.externalId })) },
    });
    await this.assertNoOtherLocation(tx, locationId, actor, claims, chosen);

    const target = await this.activateGrant(tx, grant, locationId);
    const now = new Date();
    const previousGrantIds = new Set<string>();
    const accountIds: string[] = [];
    const reactivated: string[] = [];
    const historyImports: { id: string; updatedAt: Date }[] = [];
    for (const candidate of chosen) {
      const existing = await tx.socialAccount.findUnique({
        where: {
          locationId_platform_externalId: {
            locationId,
            platform: candidate.platform,
            externalId: candidate.externalId,
          },
        },
      });
      if (existing?.grantId && existing.grantId !== target) previousGrantIds.add(existing.grantId);
      const access = {
        grantId: target,
        authProvider: grant.authProvider,
        type: candidate.type,
        name: candidate.name,
        username: candidate.username,
        accessTokenEnc: candidate.accessToken ? this.cipher.encrypt(candidate.accessToken) : null,
        status: 'ACTIVE' as const,
        statusReason: null,
        statusChangedAt: now,
        connectedAt: now,
        connectedByUserId: isInvite(actor) ? null : actor.userId,
        connectedViaInviteId: isInvite(actor) ? actor.inviteId : null,
        disconnectedAt: null,
      };
      const reused = existing?.status === 'DISCONNECTED';
      const account = existing
        ? await tx.socialAccount.update({
            where: { id: existing.id },
            data: {
              ...access,
              // Voltar a ACTIVE rearma os avisos (CON-06.5).
              ...(existing.status !== 'ACTIVE' && { noticeCycle: { increment: 1 } }),
            },
          })
        : await tx.socialAccount.create({
            data: { locationId, platform: candidate.platform, externalId: candidate.externalId, ...access },
          });
      if (existing && existing.status !== 'ACTIVE') reactivated.push(account.id);
      // HIS-01.3: primeira conexão na sub-conta ou volta depois de DISCONNECTED → 12 meses.
      if (!existing || reused) {
        const created = await this.startHistoryImport(tx, locationId, agencyId, actor, account.id);
        if (created) historyImports.push(created);
      }
      await this.claim(tx, agencyId, locationId, account.id, candidate);
      await this.audit.record(
        {
          action: existing && !reused ? 'social_account.reconnected' : 'social_account.connected',
          entity: 'social_account',
          entityId: account.id,
          data: {
            platform: candidate.platform,
            externalId: candidate.externalId,
            name: candidate.name,
            authProvider: grant.authProvider,
            ...(isInvite(actor) ? { actor: 'invite', inviteId: actor.inviteId } : { actor: 'user' }),
            ...(reused && { reused: true }),
          },
        },
        tx,
      );
      accountIds.push(account.id);
    }
    if (isInvite(actor)) {
      await this.audit.record(
        {
          action: 'connect_invite.used',
          entity: 'connect_invite',
          entityId: actor.inviteId,
          data: {
            actor: 'invite',
            inviteId: actor.inviteId,
            authProvider: grant.authProvider,
            accounts: chosen.map((c) => ({ platform: c.platform, externalId: c.externalId, name: c.name })),
          },
        },
        tx,
      );
    }
    // AGE-09.2, AGE-09.3: a conta de volta libera os posts retidos por ela.
    await this.statusListener.onActive(tx, reactivated);
    // Grants que ficaram sem conta saem sem revogar: o grant novo é da mesma pessoa.
    for (const id of previousGrantIds) {
      if ((await tx.socialAccount.count({ where: { grantId: id } })) === 0) {
        await tx.socialGrant.delete({ where: { id } });
      }
    }
    return { kind: 'done', accountIds, chosen, pending, historyImports } as const;
  }

  /**
   * Importação automática do histórico (spec 15, HIS-01.3), na transação da conexão. Autor: quem
   * conectou; pelo convite do cliente, o OWNER ativo mais antigo da agência (HIS-02.1).
   */
  private async startHistoryImport(
    tx: TenantTx,
    locationId: string,
    agencyId: string,
    actor: SelectionActor,
    accountId: string,
  ): Promise<{ id: string; updatedAt: Date } | null> {
    if (await hasActiveImport(tx, accountId)) return null;
    const requestedBy = isInvite(actor) ? await oldestOwnerId(tx, agencyId) : actor.userId;
    if (!requestedBy) return null;
    const location = await tx.location.findFirst({ where: { id: locationId }, select: { timezone: true } });
    const row = await createHistoryImport(tx, {
      locationId,
      accountId,
      months: HISTORY_IMPORT_MONTHS_DEFAULT,
      auto: true,
      requestedBy,
      timeZone: location?.timezone ?? 'America/Sao_Paulo',
      now: new Date(),
    });
    return { id: row.id, updatedAt: row.updatedAt };
  }

  /** Depois da conexão gravada. Redis fora não desfaz a conexão: o scheduler retoma (HIS-NF2). */
  private async kickHistoryImports(locationId: string, rows: { id: string; updatedAt: Date }[]) {
    const agencyId = tenantContext.get().agencyId!;
    for (const row of rows) {
      await this.historyQueue
        .enqueue(
          HISTORY_PAGE_JOB,
          { agencyId, locationId, importId: row.id },
          historyStepJobId(HISTORY_PAGE_JOB, row.id, row.updatedAt),
        )
        .catch((error: unknown) => {
          this.logger.warn({
            msg: 'history_import_not_enqueued',
            locationId,
            importId: row.id,
            error: error instanceof Error ? error.name : 'UNKNOWN',
          });
        });
    }
  }

  /** Passo 1 da Regra 3: bloqueia o grant; inexistente, não pendente ou de outra pessoa → 404. */
  private async lockGrant(tx: TenantTx, locationId: string, grantId: string, actor: SelectionActor) {
    await tx.$queryRaw`SELECT id FROM social_grants WHERE id = ${grantId}::uuid FOR UPDATE`;
    const grant = await loadGrant(tx, locationId, grantId);
    const owned = isInvite(actor)
      ? grant?.inviteId === actor.inviteId
      : grant?.createdByUserId === actor.userId;
    if (!grant || !owned) throw notFound();
    return grant;
  }

  /** Regra 3, passo 3: relê o convite `FOR SHARE`; revogado, vencido ou sub-conta arquivada → `INVITE_INVALID`. */
  private async assertInviteUsable(tx: TenantTx, locationId: string, inviteId: string) {
    await tx.$queryRaw`SELECT id FROM social_connect_invites WHERE id = ${inviteId}::uuid FOR SHARE`;
    const invite = await tx.socialConnectInvite.findFirst({
      where: {
        id: inviteId,
        locationId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
        location: { status: 'ACTIVE' },
      },
      select: { id: true },
    });
    if (!invite) throw inviteInvalid();
  }

  /**
   * Regra 10 (CON-10.7): um e-mail por confirmação (`jobId` pelo grant). A conexão já está gravada:
   * se a fila falhar, fica só o log.
   */
  private async notifyInviteCreator(
    locationId: string,
    inviteId: string,
    grantId: string,
    accountIds: string[],
  ) {
    const agencyId = tenantContext.get().agencyId!;
    await this.mailQueue
      .enqueueInviteAccountsConnected({ agencyId, locationId, inviteId, accountIds }, grantId)
      .catch(() => this.logger.warn({ msg: 'invite_mail_enqueue_failed', locationId, inviteId }));
  }

  private isExpired(grant: LockedGrant) {
    return grant.pendingExpiresAt !== null && grant.pendingExpiresAt.getTime() < Date.now();
  }

  private pendingOf(grant: LockedGrant): PendingCandidate[] {
    return grant.pendingCandidatesEnc ? openCandidates(this.cipher, grant.pendingCandidatesEnc) : [];
  }

  /** Passo 6: funde no grant ativo da mesma pessoa, ou ativa o pendente. Devolve o id do grant que vale. */
  private async activateGrant(tx: TenantTx, grant: LockedGrant, locationId: string): Promise<string> {
    const active = await tx.socialGrant.findFirst({
      where: {
        locationId,
        status: 'ACTIVE',
        authProvider: grant.authProvider,
        externalUserId: grant.externalUserId,
      },
    });
    const tokens = {
      accessTokenEnc: grant.accessTokenEnc,
      refreshTokenEnc: grant.refreshTokenEnc,
      accessExpiresAt: grant.accessExpiresAt,
      refreshExpiresAt: grant.refreshExpiresAt,
      reauthAt: grant.reauthAt,
      scopes: grant.scopes,
    };
    if (active) {
      await tx.socialGrant.update({ where: { id: active.id }, data: tokens });
      await tx.socialGrant.delete({ where: { id: grant.id } });
      return active.id;
    }
    await tx.socialGrant.update({
      where: { id: grant.id },
      data: { status: 'ACTIVE', pendingCandidatesEnc: null, pendingExpiresAt: null },
    });
    return grant.id;
  }

  /** Passo 5: conta reivindicada por outra sub-conta → 409, e nada é gravado. */
  private async assertNoOtherLocation(
    tx: TenantTx,
    locationId: string,
    actor: SelectionActor,
    claims: { locationId: string; externalId: string }[],
    chosen: PendingCandidate[],
  ) {
    const others = claims.filter((c) => c.locationId !== locationId);
    if (others.length === 0) return;
    const names = await this.visibleLocationNames(
      actor,
      others.map((c) => c.locationId),
      tx,
    );
    throw new DomainException(
      'ACCOUNT_ALREADY_CONNECTED',
      'Esta conta já está conectada em outra sub-conta',
      HttpStatus.CONFLICT,
      {
        accounts: others
          .filter((c) => chosen.some((x) => x.externalId === c.externalId))
          .map((c) => ({
            externalId: c.externalId,
            ...(names.get(c.locationId) && { locationName: names.get(c.locationId) }),
          })),
      },
    );
  }

  /** Passo 8: a reivindicação é o que o banco usa para recusar a corrida entre duas sub-contas. */
  private async claim(
    tx: TenantTx,
    agencyId: string,
    locationId: string,
    accountId: string,
    candidate: PendingCandidate,
  ) {
    await tx.socialAccountClaim.createMany({
      data: [
        { agencyId, platform: candidate.platform, externalId: candidate.externalId, locationId, accountId },
      ],
      skipDuplicates: true,
    });
    const claim = await tx.socialAccountClaim.findUniqueOrThrow({
      where: {
        agencyId_platform_externalId: {
          agencyId,
          platform: candidate.platform,
          externalId: candidate.externalId,
        },
      },
    });
    if (claim.accountId !== accountId) {
      throw new DomainException(
        'ACCOUNT_ALREADY_CONNECTED',
        'Esta conta já está conectada em outra sub-conta',
        HttpStatus.CONFLICT,
        { accounts: [{ externalId: candidate.externalId }] },
      );
    }
  }

  /** CON-03.2, CON-03.3: o nome da outra sub-conta só vai a quem tem acesso a ela. */
  private async visibleLocationNames(
    actor: SelectionActor,
    locationIds: string[],
    tx?: TenantTx,
  ): Promise<Map<string, string>> {
    const ids = [...new Set(locationIds)];
    const names = new Map<string, string>();
    if (ids.length === 0 || isInvite(actor) || !actor.agencyRole) return names;
    const client = tx ?? this.prisma.db;
    const allowed =
      actor.agencyRole === 'MEMBER'
        ? (
            await client.locationUser.findMany({ where: { userId: actor.userId, locationId: { in: ids } } })
          ).map((row) => row.locationId)
        : ids;
    const rows = await client.location.findMany({
      where: { id: { in: allowed } },
      select: { id: true, name: true },
    });
    for (const row of rows) names.set(row.id, row.name);
    return names;
  }

  /** Depois do commit: copia a foto escolhida para a chave da conta; falha vira job (CON-04.4). */
  private async copyPictures(locationId: string, chosen: PendingCandidate[], accountIds: string[]) {
    const { agencyId } = tenantContext.get();
    for (const [index, candidate] of chosen.entries()) {
      const fromKey = candidate.pictureKey;
      const accountId = accountIds[index]!;
      if (!fromKey) continue;
      const key = accountAvatarKey(locationId, accountId);
      try {
        await this.storage.copy(fromKey, key);
        await this.prisma.db.socialAccount.update({ where: { id: accountId }, data: { avatarKey: key } });
        await this.storage.delete(fromKey).catch(() => undefined);
      } catch {
        this.logger.warn({ msg: 'avatar_copy_failed', locationId, accountId });
        await this.queue
          .enqueueAvatar({ agencyId: agencyId!, locationId, accountId, fromKey })
          .catch(() => this.logger.warn({ msg: 'avatar_enqueue_failed', locationId, accountId }));
      }
    }
  }

  private async dtos(accountIds: string[]): Promise<SocialAccountDto[]> {
    const rows = await this.prisma.db.socialAccount.findMany({
      where: { id: { in: accountIds } },
      select: ACCOUNT_DTO_SELECT,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return accountIds.map((id) => toAccountDto(byId.get(id)!, this.env.MEDIA_PUBLIC_URL));
  }

  /** CON-01.8: grant vencido sai com as fotos. */
  private async discard(grant: LockedGrant) {
    await this.prisma.db.socialGrant.deleteMany({ where: { id: grant.id, status: 'PENDING' } });
    await this.deletePictures(this.pendingOf(grant));
  }

  private async deletePictures(candidates: PendingCandidate[]) {
    await Promise.all(
      candidates
        .map((c) => c.pictureKey)
        .filter((key): key is string => key !== null)
        .map((key) => this.storage.delete(key).catch(() => undefined)),
    );
  }

  private grantExpired() {
    return new DomainException(
      'OAUTH_GRANT_EXPIRED',
      'A autorização venceu. Conecte de novo.',
      HttpStatus.GONE,
    );
  }
}
