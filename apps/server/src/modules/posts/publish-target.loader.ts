import { type PostFormat, type SocialPlatform, validateTarget } from '@crmsociais/shared';
import { Injectable } from '@nestjs/common';
import type {
  PublishCredentials,
  PublishMedia,
  PublishTarget,
} from '../../integrations/social/publishers/social-publisher';
import { type ProviderAuthError, ProviderTemporaryError } from '../../integrations/social/social-provider';
import { StorageAdapter } from '../../integrations/storage/storage.adapter';
import { AppPrismaService, type TenantTx } from '../../prisma/app-prisma.service';
import type { AccountCredentials } from '../connections/grant-tokens.service';
import { ConnectionHealthService } from '../connections/health.service';
import { assetStorageKey } from '../media/asset-key';

/** Link de leitura da mídia para a rede: 1 h (AGE-NF6). */
const SIGNED_URL_TTL_S = 3_600;

/** O destino como a publicação, a verificação e a preparação o enxergam. */
export interface LoadableTarget {
  id: string;
  postId: string;
  accountId: string;
  locationId: string;
  platform: SocialPlatform;
  format: PostFormat;
  captionOverride: string | null;
  options: Record<string, unknown>;
}

/**
 * O que a publicação (Regra 7), a verificação (7b) e a preparação (6) têm em comum: montar o
 * destino com a mídia do nosso storage e validar de novo, sem rede. Roda no contexto do tenant.
 */
@Injectable()
export class PublishTargetLoader {
  constructor(
    private readonly prisma: AppPrismaService,
    private readonly storage: StorageAdapter,
    private readonly health: ConnectionHealthService,
  ) {}

  /**
   * Relê o post e valida de novo. `null` se o post sumiu ou, com `validate`, se não cabe mais. A
   * verificação lê sem validar: o que importa é achar o que já foi enviado.
   */
  async load(target: LoadableTarget, validate = true): Promise<PublishTarget | null> {
    const post = await this.prisma.db.post.findFirst({
      where: { id: target.postId, locationId: target.locationId },
      select: {
        caption: true,
        media: {
          orderBy: { position: 'asc' },
          select: {
            asset: {
              select: {
                id: true,
                kind: true,
                mime: true,
                sizeBytes: true,
                width: true,
                height: true,
                durationMs: true,
              },
            },
          },
        },
      },
    });
    if (!post) return null;
    const assets = post.media.map(({ asset }) => ({ ...asset, sizeBytes: Number(asset.sizeBytes) }));
    const caption = target.captionOverride ?? post.caption;
    const issues = validateTarget({
      platform: target.platform,
      format: target.format as Parameters<typeof validateTarget>[0]['format'],
      caption,
      media: assets,
      options: target.options,
    });
    if (validate && issues.length > 0) return null;

    const media: PublishMedia[] = assets.map((asset) => {
      const key = assetStorageKey(target.locationId, asset.id);
      return {
        assetId: asset.id,
        kind: asset.kind,
        mime: asset.mime,
        sizeBytes: asset.sizeBytes,
        width: asset.width,
        height: asset.height,
        durationMs: asset.durationMs,
        signedUrl: () => this.storage.presignGet(key, SIGNED_URL_TTL_S),
        readRange: (offset, length) => this.storage.readRange(key, offset, length),
        openRead: () => this.storage.openRead(key),
      };
    });
    return {
      id: target.id,
      postId: target.postId,
      platform: target.platform,
      format: target.format,
      caption,
      options: target.options,
      media,
    };
  }

  /** AGE-08.4: a rede recusou o acesso, a conta passa a `NEEDS_REAUTH` (Regra 6 da spec 01). */
  async markNeedsReauth(accountId: string, error: ProviderAuthError): Promise<void> {
    const account = await this.prisma.db.socialAccount.findFirst({
      where: { id: accountId },
      select: { grantId: true },
    });
    if (account?.grantId) await this.health.markGrantNeedsReauth(account.grantId, error.reason);
  }
}

/** Só o que o publisher precisa: o token não vai além disso (AGE-NF6). */
export function publishCredentials(credentials: AccountCredentials): PublishCredentials {
  return {
    accountId: credentials.accountId,
    externalId: credentials.externalId,
    accessToken: credentials.accessToken,
  };
}

/** Só o tipo do erro vai para log e auditoria: nunca a mensagem da rede. */
/** Código da rede no erro temporário (ex.: `100/2207066`), só para o log do diagnóstico. */
export function providerCode(error: unknown): string | undefined {
  return error instanceof ProviderTemporaryError ? error.providerCode : undefined;
}

export function errorKind(error: unknown): string {
  if (error instanceof ProviderTemporaryError) return error.kind;
  if (error instanceof Error) return error.name;
  return 'UNKNOWN';
}

/** Trava o post do destino antes de mexer nele: a ordem do gatilho e da edição, sem impasse. */
export async function lockPostOf(tx: TenantTx, targetId: string): Promise<void> {
  await tx.$queryRaw`
    SELECT p.id FROM posts p
    WHERE p.id = (SELECT post_id FROM post_targets WHERE id = ${targetId}::uuid)
    FOR UPDATE`;
}
