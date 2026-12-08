/**
 * Login do Facebook (Páginas e Instagram vinculado), design da spec 01: tabela de escopos e
 * validade, Regra 4 (elegibilidade) e Regra 6 (erro → motivo). Não renova nem revoga (ADR-017).
 */
import { z } from '@crmsociais/shared';
import {
  assertValid,
  fromUnix,
  INSTAGRAM_FIELDS,
  instagramSchema,
  MetaGraph,
  pagingSchema,
  parse,
  tokenSchema,
  type MetaAppConfig,
} from './meta-graph';
import {
  ProviderTemporaryError,
  type AccountCandidate,
  type AccountSnapshot,
  type AuthorizeInput,
  type CheckAccountInput,
  type ExchangeInput,
  type ProviderGrant,
  type SocialProvider,
} from './social-provider';

export { DEFAULT_GRAPH_VERSION } from './meta-graph';

/** Teto da paginação de `/me/accounts`: 100 Páginas por pedido. */
const MAX_ACCOUNT_PAGES = 10;

const PAGE_FIELDS = 'id,name,picture';
const ACCOUNTS_FIELDS = `${PAGE_FIELDS},tasks,access_token,instagram_business_account{${INSTAGRAM_FIELDS}}`;
const CANNOT_PUBLISH = 'Você precisa poder publicar nesta Página';

const pictureSchema = z.object({ data: z.object({ url: z.string().optional() }) }).optional();

const pageSchema = z.object({ id: z.string().min(1), name: z.string(), picture: pictureSchema });

const accountsSchema = z.object({
  data: z.array(
    pageSchema.extend({
      tasks: z.array(z.string()).default([]),
      access_token: z.string().optional(),
      instagram_business_account: instagramSchema.optional(),
    }),
  ),
  paging: pagingSchema,
});

export type MetaFacebookConfig = MetaAppConfig;

export class MetaFacebookProvider implements SocialProvider {
  readonly provider = 'META_FACEBOOK';
  readonly usesPkce = false;
  private readonly graph: MetaGraph;

  constructor(config: MetaFacebookConfig) {
    this.graph = new MetaGraph(this.provider, config);
  }

  authorizeUrl({ state, redirectUri }: AuthorizeInput): string {
    return this.graph.authorizeUrl(state, redirectUri);
  }

  async exchangeCode({ code, redirectUri }: ExchangeInput): Promise<ProviderGrant> {
    const short = await this.graph.exchangeCode(code, redirectUri);
    const long = parse(
      tokenSchema,
      await this.graph.get('long_lived_token', 'oauth/access_token', {
        ...this.graph.app(),
        grant_type: 'fb_exchange_token',
        fb_exchange_token: short.access_token,
      }),
    );
    const info = await this.graph.debugToken(long.access_token);
    if (!info.user_id) throw new ProviderTemporaryError('BAD_RESPONSE');
    return {
      externalUserId: info.user_id,
      accessToken: long.access_token,
      refreshToken: null,
      accessExpiresAt: fromUnix(info.expires_at),
      refreshExpiresAt: null,
      reauthAt: fromUnix(info.data_access_expires_at),
      scopes: info.scopes,
    };
  }

  async listCandidates(grant: ProviderGrant): Promise<AccountCandidate[]> {
    const candidates: AccountCandidate[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_ACCOUNT_PAGES; page++) {
      // Segue o cursor, e não `paging.next`: a URL pronta viria da resposta e levaria o token.
      const { data, paging } = parse(
        accountsSchema,
        await this.graph.getAs(grant.accessToken, 'list_accounts', 'me/accounts', {
          fields: ACCOUNTS_FIELDS,
          limit: '100',
          ...(after && { after }),
        }),
      );
      for (const item of data) {
        const accessToken = item.access_token ?? null;
        const canPublish = accessToken !== null && item.tasks.includes('CREATE_CONTENT');
        candidates.push({
          platform: 'FACEBOOK',
          type: 'FACEBOOK_PAGE',
          externalId: item.id,
          name: item.name,
          username: null,
          pictureUrl: item.picture?.data.url ?? null,
          accessToken,
          ineligibleReason: canPublish ? null : CANNOT_PUBLISH,
        });
        const instagram = item.instagram_business_account;
        if (instagram) {
          candidates.push({
            platform: 'INSTAGRAM',
            type: 'INSTAGRAM_BUSINESS',
            externalId: instagram.id,
            name: instagram.name || instagram.username || item.name,
            username: instagram.username ?? null,
            pictureUrl: instagram.profile_picture_url ?? null,
            accessToken,
            // O Instagram vinculado publica com o token da Página: sem token, não há como.
            ineligibleReason: accessToken === null ? CANNOT_PUBLISH : null,
          });
        }
      }
      after = paging?.next ? paging.cursors?.after : undefined;
      if (!after) break;
    }
    return candidates;
  }

  async checkAccount({
    grant,
    platform,
    externalId,
    accountToken,
  }: CheckAccountInput): Promise<AccountSnapshot> {
    // O token da Página não vence; o do usuário vence em ~60 dias e não diz nada sobre a conta.
    const token = accountToken ?? grant.accessToken;
    const info = await this.graph.debugToken(token);
    assertValid(info);
    const body = await this.graph.getAs(token, 'check_account', encodeURIComponent(externalId), {
      fields: platform === 'INSTAGRAM' ? INSTAGRAM_FIELDS : PAGE_FIELDS,
    });
    const base = { scopes: info.scopes, reauthAt: fromUnix(info.data_access_expires_at) };
    if (platform === 'INSTAGRAM') {
      const instagram = parse(instagramSchema, body);
      return {
        ...base,
        name: instagram.name || instagram.username || externalId,
        username: instagram.username ?? null,
        pictureUrl: instagram.profile_picture_url ?? null,
      };
    }
    const page = parse(pageSchema, body);
    return { ...base, name: page.name, username: null, pictureUrl: page.picture?.data.url ?? null };
  }
}
