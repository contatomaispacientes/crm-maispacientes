/** Posts em colaboração no Instagram (spec 16). Regras puras, usadas pelo composer, pela api e pelo MCP. */
import type { PostFormat, PostIssue } from './posts.js';
import type { SocialPlatform } from './social.js';

/** Até 3 colaboradores por post (COL-01.2). */
export const COLLAB_MAX = 3;

/** Formatos que aceitam colaboradores em cada rede (COL-01.3). Facebook: depende da tarefa 5. */
export const COLLAB_FORMATS: Readonly<Partial<Record<SocialPlatform, readonly PostFormat[]>>> = Object.freeze(
  {
    INSTAGRAM: Object.freeze(['PHOTO', 'CAROUSEL', 'REEL'] as const),
  },
);

/**
 * Nome de usuário do Instagram já normalizado (COL-01.2): 1 a 30 caracteres, letras minúsculas,
 * números, ponto e sublinhado, sem ponto no início, no fim nem ponto duplo.
 */
export const INSTAGRAM_HANDLE_REGEX = /^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9._]{1,30}$/;

/** Tira espaços e o `@` inicial e põe em minúsculas (COL-01.2). Não valida. */
export const normalizeInstagramHandle = (value: string): string =>
  value.trim().replace(/^@/, '').toLowerCase();

export const isValidInstagramHandle = (value: string): boolean =>
  INSTAGRAM_HANDLE_REGEX.test(normalizeInstagramHandle(value));

/**
 * Colaboradores de um destino, lidos de `options.collaborators` (COL-01.6). Destinos antigos têm
 * `options = {}`: ausente ou fora do formato vira lista vazia.
 */
export function collaboratorsOf(options: unknown): string[] {
  if (typeof options !== 'object' || options === null) return [];
  const list = (options as { collaborators?: unknown }).collaborators;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
}

/** O formato aceita colaboradores na rede (COL-01.3). */
export const supportsCollaborators = (platform: SocialPlatform, format: PostFormat): boolean =>
  COLLAB_FORMATS[platform]?.includes(format) ?? false;

/**
 * Filtro "Em colaboração" (COL-04.2) no calendário, na lista e nas Estatísticas: `yes` = algum destino
 * com colaboradores (nas Estatísticas, o próprio destino); `no` = nenhum.
 */
export const COLLAB_FILTERS = ['yes', 'no'] as const;
export type CollabFilter = (typeof COLLAB_FILTERS)[number];

export const COLLAB_FILTER_LABELS: Readonly<Record<CollabFilter, string>> = Object.freeze({
  yes: 'Em colaboração',
  no: 'Sem colaboração',
});

/** Status de cada convite depois da publicação (COL-03.1). */
export const COLLAB_INVITE_STATUSES = ['PENDING', 'ACCEPTED', 'DECLINED', 'UNKNOWN'] as const;
export type CollabInviteStatus = (typeof COLLAB_INVITE_STATUSES)[number];

export const COLLAB_INVITE_STATUS_LABELS: Readonly<Record<CollabInviteStatus, string>> = Object.freeze({
  PENDING: 'Pendente',
  ACCEPTED: 'Aceito',
  DECLINED: 'Recusado',
  UNKNOWN: 'Desconhecido',
});

/** Convite de um colaborador, lido junto com a coleta de métricas (COL-03.2). */
export interface CollabInvite {
  /** Destino Instagram do convite (um post pode ter mais de uma conta do Instagram). */
  targetId: string;
  username: string;
  status: CollabInviteStatus;
  checkedAt: string;
}

/** Mensagens pt-BR da spec 16. */
export const COLLAB_MESSAGES = Object.freeze({
  /** COL-01.4: nota do campo no composer. */
  INVITE_NOTE:
    'Cada conta convidada recebe um convite no Instagram. O post só aparece no perfil dela depois que ela aceitar. Peça para conferir em Atividade → Convites de colaboração.',
  /** COL-02.2: a rede recusou um colaborador. */
  REJECTED:
    'O Instagram recusou um colaborador. Confira os @ e se as contas aceitam convites de colaboração.',
  /** COL-03.2: dica no post publicado. */
  INVITE_HINT:
    'Se o convite não chegou, peça para a conta abrir o perfil dela → Atividade → Convites de colaboração.',
  /** COL-05.3: nota do destino Facebook. */
  FACEBOOK_NOTE: 'O Facebook não permite convidar colaboradores por integração neste tipo de post.',
  /** COL-05.3: complemento quando o mesmo post tem Instagram em collab. */
  FACEBOOK_NOTE_WITH_INSTAGRAM: 'Só o Instagram sai em colaboração neste post.',
  /** COL-01.3: aviso ao trocar para um formato sem colaboração. */
  FORMAT_CHANGED: 'Este formato não aceita colaboradores. Os colaboradores foram retirados.',
  // Erros do campo (COL-01.2, COL-01.3).
  HANDLE_INVALID:
    'Use um @ válido do Instagram: até 30 letras, números, pontos ou sublinhados, sem ponto no início, no fim ou repetido.',
  TOO_MANY: `Escolha até ${COLLAB_MAX} colaboradores.`,
  REPEATED: 'Este colaborador já está na lista.',
  OWN_ACCOUNT: 'A conta que publica não pode ser colaboradora do próprio post.',
  FORMAT_NOT_SUPPORTED: 'Colaboradores só valem em foto, carrossel e reel no Instagram.',
  ONLY_INSTAGRAM: 'Colaboradores só valem no Instagram.',
});

export interface CollaboratorCheckInput {
  platform: SocialPlatform;
  format: PostFormat;
  /** Como digitados ou já normalizados. */
  collaborators: readonly string[];
  /** `@` da conta que publica (`social_accounts.username`), quando conhecido. */
  accountUsername?: string | null;
}

const FIELD = 'options.collaborators';

/**
 * Validação cruzada dos colaboradores de um destino (COL-01.2, COL-01.3): rede e formato, quantidade,
 * nome válido, repetição e o próprio @ da conta. Pura; os erros apontam o item (`options.collaborators.1`).
 */
export function collaboratorIssues(input: CollaboratorCheckInput): PostIssue[] {
  if (input.collaborators.length === 0) return [];
  if (!COLLAB_FORMATS[input.platform]) {
    return [{ code: 'FIELD_INVALID', field: FIELD, message: COLLAB_MESSAGES.ONLY_INSTAGRAM }];
  }
  const issues: PostIssue[] = [];
  if (!supportsCollaborators(input.platform, input.format)) {
    issues.push({ code: 'FIELD_INVALID', field: FIELD, message: COLLAB_MESSAGES.FORMAT_NOT_SUPPORTED });
  }
  if (input.collaborators.length > COLLAB_MAX) {
    issues.push({ code: 'FIELD_INVALID', field: FIELD, message: COLLAB_MESSAGES.TOO_MANY });
  }
  const own = input.accountUsername ? normalizeInstagramHandle(input.accountUsername) : null;
  const seen = new Set<string>();
  input.collaborators.forEach((raw, index) => {
    const handle = normalizeInstagramHandle(raw);
    const field = `${FIELD}.${index}`;
    if (!INSTAGRAM_HANDLE_REGEX.test(handle)) {
      issues.push({ code: 'FIELD_INVALID', field, message: COLLAB_MESSAGES.HANDLE_INVALID });
    } else if (seen.has(handle)) {
      issues.push({ code: 'FIELD_INVALID', field, message: COLLAB_MESSAGES.REPEATED });
    } else if (own !== null && handle === own) {
      issues.push({ code: 'FIELD_INVALID', field, message: COLLAB_MESSAGES.OWN_ACCOUNT });
    }
    seen.add(handle);
  });
  return issues;
}
