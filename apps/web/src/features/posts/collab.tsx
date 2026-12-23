import { Users } from 'lucide-react';
import {
  COLLAB_FILTER_LABELS,
  COLLAB_FILTERS,
  COLLAB_INVITE_STATUS_LABELS,
  COLLAB_MESSAGES,
  type CollabFilter,
  type CollabInvite,
  type CollabInviteStatus,
} from '@crmsociais/shared';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { STATUS_TONE_CLASS, type StatusTone } from './post-labels';

/**
 * Colaboradores de um destino (spec 16): o campo `collaborators` das respostas ou, na falta dele,
 * `options.collaborators` (o detalhe do post traz as opções do destino).
 */
export function targetCollaborators(target: object): string[] {
  const own = (target as { collaborators?: unknown }).collaborators;
  const options = (target as { options?: { collaborators?: unknown } }).options;
  const list = Array.isArray(own) ? own : Array.isArray(options?.collaborators) ? options.collaborators : [];
  return list.filter((item): item is string => typeof item === 'string' && item !== '');
}

/**
 * Todos os colaboradores do post, sem repetir (um post pode ter mais de uma conta do Instagram).
 * Destino cancelado fica de fora, como no filtro "Em colaboração" do servidor (COL-04.1, COL-04.2).
 */
export function postCollaborators(targets: readonly object[]): string[] {
  const live = targets.filter((target) => (target as { status?: unknown }).status !== 'CANCELED');
  return [...new Set(live.flatMap(targetCollaborators))];
}

export const collabLabel = (collaborators: readonly string[]) =>
  `Em colaboração com ${collaborators.map((handle) => `@${handle}`).join(', ')}`;

/**
 * Selo "Collab" (COL-04.1): os @ vão no rótulo acessível e na dica. Sem colaboradores, não aparece.
 */
export function CollabBadge({
  collaborators,
  compact = false,
  className,
}: {
  collaborators: readonly string[];
  compact?: boolean;
  className?: string;
}) {
  if (collaborators.length === 0) return null;
  const label = collabLabel(collaborators);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-collab=""
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full font-medium whitespace-nowrap',
        STATUS_TONE_CLASS.info,
        compact ? 'px-1 text-[0.6875rem] leading-4' : 'px-2 py-0.5 text-xs',
        className,
      )}
    >
      <Users aria-hidden className={compact ? 'size-3' : 'size-3.5'} />
      Collab
    </span>
  );
}

/** Filtro "Em colaboração" (COL-04.2): Todos, Sim ou Não, na URL como `colab=sim|nao`. */
export function CollabFilterSelect({
  value,
  onChange,
  className,
}: {
  value: CollabFilter | null;
  onChange: (value: CollabFilter | null) => void;
  className?: string;
}) {
  return (
    <div className={cn('w-full sm:w-52', className)}>
      <Select
        aria-label="Em colaboração"
        value={value ?? ''}
        onChange={(event) => onChange((event.target.value || null) as CollabFilter | null)}
      >
        <option value="">Em colaboração: todos</option>
        {COLLAB_FILTERS.map((filter) => (
          <option key={filter} value={filter}>
            Em colaboração: {COLLAB_FILTER_LABELS[filter].toLowerCase()}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** Na URL, o filtro fica em português (`colab=sim|nao`), como os outros filtros das telas. */
export const COLLAB_URL_VALUES: Readonly<Record<CollabFilter, string>> = { yes: 'sim', no: 'nao' };

export function readCollabParam(value: string | null | undefined): CollabFilter | null {
  return COLLAB_FILTERS.find((filter) => COLLAB_URL_VALUES[filter] === value) ?? null;
}

const INVITE_TONE: Readonly<Record<CollabInviteStatus, StatusTone>> = {
  PENDING: 'warning',
  ACCEPTED: 'success',
  DECLINED: 'danger',
  UNKNOWN: 'neutral',
};

/**
 * Convites do destino Instagram publicado (COL-03.2): cada @ com o status e a data da última
 * leitura; antes da primeira leitura, "Aguardando leitura". Mais a dica de onde aceitar.
 */
export function CollabInvites({
  collaborators,
  invites,
  formatDate,
}: {
  collaborators: readonly string[];
  invites: readonly CollabInvite[];
  formatDate: (iso: string) => string;
}) {
  const handles = [...new Set([...collaborators, ...invites.map((invite) => invite.username)])];
  if (handles.length === 0) return null;
  const byHandle = new Map(invites.map((invite) => [invite.username, invite]));
  return (
    <div className="space-y-2 rounded-md bg-secondary/50 p-2 text-sm">
      <p className="font-medium">Convites de colaboração</p>
      <ul aria-label="Convites de colaboração" className="space-y-1">
        {handles.map((handle) => {
          const invite = byHandle.get(handle);
          return (
            <li key={handle} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-medium break-all">@{handle}</span>
              <span
                className={cn(
                  'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium',
                  STATUS_TONE_CLASS[invite ? INVITE_TONE[invite.status] : 'neutral'],
                )}
              >
                {invite ? COLLAB_INVITE_STATUS_LABELS[invite.status] : 'Aguardando leitura'}
              </span>
              {invite && (
                <span className="text-xs text-muted-foreground">lido em {formatDate(invite.checkedAt)}</span>
              )}
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">{COLLAB_MESSAGES.INVITE_HINT}</p>
    </div>
  );
}
