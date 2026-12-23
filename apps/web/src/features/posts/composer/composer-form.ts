import {
  COMMENT_RULES,
  POST_RULES,
  SOCIAL_PLATFORMS,
  countText,
  fromZonedParts,
  suggestFormat,
  zonedParts,
  type AssetDto,
  type PostDetail,
  type PostFormat,
  type SocialAccountDto,
  type SocialPlatform,
  type TargetInputData,
  type TextCount,
  type UpdatePostInput,
} from '@crmsociais/shared';
import type { CreatePostRequest } from '../posts-api';

/**
 * Formulário do composer (design da spec 03, Composer) e a conversão para o corpo da API.
 * Um único horário pretendido por post (CMP-06.7); os ajustes valem para a rede inteira: todas as
 * contas da mesma rede recebem a mesma legenda, comentário, formato e opções (CMP-04.3).
 */

/** Ajustes de uma rede. Texto vazio no ajuste de legenda ou comentário usa o texto-base. */
export interface NetworkValues {
  caption: string;
  firstComment: string;
  /** `''` = formato sugerido pela mídia (Regra 8.1). */
  format: PostFormat | '';
  /** Facebook. */
  link: string;
  /** TikTok e YouTube; `''` = ainda não escolhida. */
  privacy: string;
  /** TikTok. */
  allowComments: boolean;
  allowDuet: boolean;
  allowStitch: boolean;
  brandContent: boolean;
  brandOrganic: boolean;
  /** YouTube. */
  title: string;
  madeForKids: '' | 'sim' | 'nao';
  /** YouTube, separadas por vírgula. */
  tags: string;
  /** Instagram: colaboradores já normalizados, sem `@` (COL-01.1). */
  collaborators: string[];
}

export interface ComposerValues {
  caption: string;
  firstComment: string;
  /** `AAAA-MM-DD` no fuso da sub-conta; vazio = sem dia pretendido. */
  plannedDate: string;
  /** `HH:mm` (24 h). */
  plannedTime: string;
  accountIds: string[];
  /** Mídias na ordem do post; valem para todos os destinos (CMP-04.4). */
  media: AssetDto[];
  /** "Personalizar por rede": legenda e comentário próprios em cada aba (CMP-04.3, CMP-11.1). */
  customize: boolean;
  networks: Record<SocialPlatform, NetworkValues>;
}

export const emptyNetwork = (): NetworkValues => ({
  caption: '',
  firstComment: '',
  format: '',
  link: '',
  privacy: '',
  allowComments: true,
  allowDuet: false,
  allowStitch: false,
  brandContent: false,
  brandOrganic: false,
  title: '',
  madeForKids: '',
  tags: '',
  collaborators: [],
});

const emptyNetworks = () =>
  Object.fromEntries(SOCIAL_PLATFORMS.map((platform) => [platform, emptyNetwork()])) as Record<
    SocialPlatform,
    NetworkValues
  >;

export const HOUR_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const DEFAULT_HOUR = '09:00';

/** Valores de um post novo, com o dia, a hora e a conta da URL (CMP-08.1, CMP-08.4). */
export function newPostValues(prefill: {
  date?: string | null;
  time?: string | null;
  accountId?: string | null;
}) {
  const date = prefill.date && DATE_PATTERN.test(prefill.date) ? prefill.date : '';
  const time = prefill.time && HOUR_PATTERN.test(prefill.time) ? prefill.time : date ? DEFAULT_HOUR : '';
  return {
    caption: '',
    firstComment: '',
    plannedDate: date,
    plannedTime: time,
    accountIds: prefill.accountId ? [prefill.accountId] : [],
    media: [],
    customize: false,
    networks: emptyNetworks(),
  } satisfies ComposerValues;
}

const pad = (value: number) => String(value).padStart(2, '0');

/** Valores de um post existente. Os ajustes de cada rede vêm do primeiro destino dela. */
export function postValues(post: PostDetail, media: AssetDto[], timeZone: string): ComposerValues {
  const networks = emptyNetworks();
  const seen = new Set<SocialPlatform>();
  let customize = false;
  const mediaKinds = media.map((item) => ({ kind: item.kind }));
  for (const target of post.targets) {
    if (target.status === 'CANCELED' || seen.has(target.platform)) continue;
    seen.add(target.platform);
    const options = target.options as Record<string, unknown>;
    const link = typeof options.link === 'string' ? options.link : '';
    const suggested = suggestFormat(target.platform, mediaKinds, { link: link || undefined });
    const tags = Array.isArray(options.tags) ? options.tags.filter((tag) => typeof tag === 'string') : [];
    networks[target.platform] = {
      ...emptyNetwork(),
      caption: target.captionOverride ?? '',
      firstComment: target.firstCommentOverride ?? '',
      format: target.format === suggested ? '' : target.format,
      link,
      privacy: typeof options.privacy === 'string' ? options.privacy : '',
      allowComments: options.allowComments !== false,
      allowDuet: options.allowDuet === true,
      allowStitch: options.allowStitch === true,
      brandContent: options.brandContent === true,
      brandOrganic: options.brandOrganic === true,
      title: typeof options.title === 'string' ? options.title : '',
      madeForKids: options.madeForKids === true ? 'sim' : options.madeForKids === false ? 'nao' : '',
      tags: tags.join(', '),
      collaborators: Array.isArray(options.collaborators)
        ? options.collaborators.filter((item): item is string => typeof item === 'string')
        : [],
    };
    if (target.captionOverride !== null || target.firstCommentOverride !== null) customize = true;
  }
  const at = post.plannedAt ?? post.scheduledAt;
  const parts = at ? zonedParts(new Date(at), timeZone) : null;
  return {
    caption: post.caption,
    firstComment: post.firstComment ?? '',
    plannedDate: parts ? `${parts.year}-${pad(parts.month)}-${pad(parts.day)}` : '',
    plannedTime: parts ? `${pad(parts.hour)}:${pad(parts.minute)}` : '',
    accountIds: post.targets.filter((t) => t.status !== 'CANCELED').map((t) => t.accountId),
    media,
    customize,
    networks,
  };
}

/** Formato efetivo de uma rede: o escolhido na aba ou o sugerido pela mídia. */
export function effectiveFormat(
  platform: SocialPlatform,
  values: Pick<ComposerValues, 'media' | 'networks'>,
) {
  const network = values.networks[platform];
  if (network.format) return network.format;
  return suggestFormat(
    platform,
    values.media.map((item) => ({ kind: item.kind })),
    { link: network.link.trim() || undefined },
  );
}

/** Opções da rede no formato do schema (`TargetInput.options`). */
export function networkOptions(platform: SocialPlatform, network: NetworkValues): Record<string, unknown> {
  switch (platform) {
    case 'FACEBOOK':
      return network.link.trim() ? { link: network.link.trim() } : {};
    case 'TIKTOK':
      return {
        ...(network.privacy ? { privacy: network.privacy } : {}),
        allowComments: network.allowComments,
        allowDuet: network.allowDuet,
        allowStitch: network.allowStitch,
        brandContent: network.brandContent,
        brandOrganic: network.brandOrganic,
      };
    case 'YOUTUBE': {
      const tags = network.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean);
      return {
        ...(network.title.trim() ? { title: network.title.trim() } : {}),
        ...(network.privacy ? { privacy: network.privacy } : {}),
        ...(network.madeForKids ? { madeForKids: network.madeForKids === 'sim' } : {}),
        ...(tags.length ? { tags } : {}),
      };
    }
    case 'INSTAGRAM':
      // Colaboradores (COL-01.6): só quando há, para o destino sem collab seguir com `{}`.
      return network.collaborators.length > 0 ? { collaborators: [...network.collaborators] } : {};
  }
}

const textOrNull = (value: string) => (value.trim() === '' ? null : value);

/** Destino de uma conta, como o servidor recebe. */
export interface ComposerTarget {
  accountId: string;
  platform: SocialPlatform;
  format: PostFormat;
  captionOverride: string | null;
  firstCommentOverride: string | null;
  options: Record<string, unknown>;
}

/** Destinos das contas escolhidas, na ordem da escolha. Conta que sumiu da lista fica de fora. */
export function buildTargets(
  values: ComposerValues,
  accounts: readonly SocialAccountDto[],
): ComposerTarget[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  return values.accountIds.flatMap((accountId) => {
    const account = byId.get(accountId);
    if (!account) return [];
    const network = values.networks[account.platform];
    return [
      {
        accountId,
        platform: account.platform,
        format: effectiveFormat(account.platform, values),
        captionOverride: values.customize ? textOrNull(network.caption) : null,
        firstCommentOverride: values.customize ? textOrNull(network.firstComment) : null,
        options: networkOptions(account.platform, network),
      },
    ];
  });
}

/** Instante do dia e hora pretendidos no fuso da sub-conta, ou `null` sem dia (CMP-08.2). */
export function plannedAtOf(values: Pick<ComposerValues, 'plannedDate' | 'plannedTime'>, timeZone: string) {
  if (!DATE_PATTERN.test(values.plannedDate)) return null;
  const [year, month, day] = values.plannedDate.split('-').map(Number) as [number, number, number];
  const time = HOUR_PATTERN.test(values.plannedTime) ? values.plannedTime : DEFAULT_HOUR;
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return fromZonedParts({ year, month, day, hour, minute }, timeZone).toISOString();
}

const toTargetInput = ({ platform: _platform, ...target }: ComposerTarget): TargetInputData =>
  target as TargetInputData;

/** Corpo do `POST /posts` (rascunho, sem `schedule`; agendar é da tarefa 13). */
export function toCreateBody(
  values: ComposerValues,
  accounts: readonly SocialAccountDto[],
  timeZone: string,
): CreatePostRequest {
  return {
    caption: values.caption,
    firstComment: textOrNull(values.firstComment),
    plannedAt: plannedAtOf(values, timeZone),
    mediaAssetIds: values.media.map((item) => item.id),
    targets: buildTargets(values, accounts).map(toTargetInput),
  };
}

/** Corpo do `PATCH /posts/:id`: lista completa de destinos e a versão aberta (AGE-04.4). */
export function toUpdateBody(
  values: ComposerValues,
  accounts: readonly SocialAccountDto[],
  timeZone: string,
  version: number,
  options: { includePlannedAt: boolean },
): UpdatePostInput {
  return {
    version,
    caption: values.caption,
    firstComment: textOrNull(values.firstComment),
    ...(options.includePlannedAt ? { plannedAt: plannedAtOf(values, timeZone) } : {}),
    mediaAssetIds: values.media.map((item) => item.id),
    targets: buildTargets(values, accounts).map(toTargetInput),
  };
}

/** Limite de texto de uma rede num formato. */
export interface TextLimit {
  platform: SocialPlatform;
  max: number;
  count: TextCount;
}

/** Limite da legenda de cada destino; o menor vale para a legenda-base (CMP-04.5). */
export function captionLimits(targets: readonly Pick<ComposerTarget, 'platform' | 'format'>[]): TextLimit[] {
  return targets.flatMap(({ platform, format }) => {
    const rule = POST_RULES[platform][format];
    return rule ? [{ platform, max: rule.caption.max, count: rule.caption.count }] : [];
  });
}

/** Limite do comentário das redes escolhidas que o publicam (CMP-11.2). */
export function commentLimits(platforms: readonly SocialPlatform[]): TextLimit[] {
  return [...new Set(platforms)].flatMap((platform) => {
    const rule = COMMENT_RULES[platform];
    return rule ? [{ platform, max: rule.max, count: rule.count }] : [];
  });
}

/** O limite mais apertado para o texto: o de menor folga (o `count` de cada rede conta diferente). */
export function tightestLimit(text: string, limits: readonly TextLimit[]) {
  let best: { limit: TextLimit; used: number } | null = null;
  for (const limit of limits) {
    const used = countText(text, limit.count);
    if (!best || limit.max - used < best.limit.max - best.used) best = { limit, used };
  }
  return best;
}
