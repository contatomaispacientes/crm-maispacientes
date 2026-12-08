/**
 * Instagram sem Página pelo Unified Login da Meta (ADR-019): Login do Facebook para Empresas com uma
 * configuração "Instagram Login Compatible". O token é do usuário de sistema de integração do
 * portfólio do cliente, sem expiração: não renova nem revoga. Regra 4 (elegibilidade) e Regra 6.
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
  type DebugTokenInfo,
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

/** Teto da paginação de `/me/assigned_instagram_accounts`: 100 contas por pedido. */
const MAX_ACCOUNT_PAGES = 10;

const assignedSchema = z.object({ data: z.array(instagramSchema), paging: pagingSchema });

/** Validade mostrada: o primeiro prazo que vier (token ou janela de acesso a dados); nenhum = `null`. */
const reauthAt = (info: DebugTokenInfo) => {
  const dates = [fromUnix(info.expires_at), fromUnix(info.data_access_expires_at)].filter(
    (date): date is Date => date !== null,
  );
  return dates.length ? new Date(Math.min(...dates.map((date) => date.getTime()))) : null;
};

export class MetaInstagramProvider implements SocialProvider {
  readonly provider = 'META_INSTAGRAM';
  readonly usesPkce = false;
  private readonly graph: MetaGraph;

  constructor(config: MetaAppConfig) {
    this.graph = new MetaGraph(this.provider, config);
  }

  authorizeUrl({ state, redirectUri }: AuthorizeInput): string {
    // Configurações de usuário de sistema exigem o fluxo de código explícito.
    return this.graph.authorizeUrl(state, redirectUri, { override_default_response_type: 'true' });
  }

  async exchangeCode({ code, redirectUri }: ExchangeInput): Promise<ProviderGrant> {
    // O token já sai com a validade da configuração: não há troca de curto por longo.
    const { access_token } = await this.graph.exchangeCode(code, redirectUri);
    const info = await this.graph.debugToken(access_token);
    if (!info.user_id) throw new ProviderTemporaryError('BAD_RESPONSE');
    return {
      externalUserId: info.user_id,
      accessToken: access_token,
      refreshToken: null,
      accessExpiresAt: fromUnix(info.expires_at),
      refreshExpiresAt: null,
      reauthAt: reauthAt(info),
      scopes: info.scopes,
    };
  }

  async listCandidates(grant: ProviderGrant): Promise<AccountCandidate[]> {
    const candidates: AccountCandidate[] = [];
    let after: string | undefined;
    for (let page = 0; page < MAX_ACCOUNT_PAGES; page++) {
      // Segue o cursor, e não `paging.next`: a URL pronta viria da resposta e levaria o token.
      const { data, paging } = parse(
        assignedSchema,
        await this.graph.getAs(grant.accessToken, 'list_accounts', 'me/assigned_instagram_accounts', {
          fields: INSTAGRAM_FIELDS,
          limit: '100',
          ...(after && { after }),
        }),
      );
      for (const item of data) {
        // A Meta só deixa conectar contas profissionais neste login, e a API não diz se é
        // Business ou Creator: todas entram como INSTAGRAM_BUSINESS, como no caminho pelo Facebook.
        candidates.push({
          platform: 'INSTAGRAM',
          type: 'INSTAGRAM_BUSINESS',
          externalId: item.id,
          name: item.name || item.username || item.id,
          username: item.username ?? null,
          pictureUrl: item.profile_picture_url ?? null,
          accessToken: null,
          ineligibleReason: null,
        });
      }
      after = paging?.next ? paging.cursors?.after : undefined;
      if (!after) break;
    }
    return candidates;
  }

  async checkAccount({ grant, externalId }: CheckAccountInput): Promise<AccountSnapshot> {
    const info = await this.graph.debugToken(grant.accessToken);
    assertValid(info);
    const instagram = parse(
      instagramSchema,
      await this.graph.getAs(grant.accessToken, 'check_account', encodeURIComponent(externalId), {
        fields: INSTAGRAM_FIELDS,
      }),
    );
    return {
      name: instagram.name || instagram.username || externalId,
      username: instagram.username ?? null,
      pictureUrl: instagram.profile_picture_url ?? null,
      scopes: info.scopes,
      reauthAt: reauthAt(info),
    };
  }
}
