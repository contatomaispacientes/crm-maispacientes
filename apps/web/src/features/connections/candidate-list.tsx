import { useEffect, useId, useState } from 'react';
import { Clock } from 'lucide-react';
import { PLATFORM_LABELS, type GrantCandidate, type SocialAccountType } from '@crmsociais/shared';
import { cn } from '@/lib/utils';
import { PlatformIcon } from './platform-icon';

/** Grupos da seleção, na ordem em que aparecem (CON-02.3: Página e Instagram separados). */
export const CANDIDATE_GROUPS: ReadonlyArray<{ type: SocialAccountType; label: string }> = [
  { type: 'FACEBOOK_PAGE', label: 'Páginas do Facebook' },
  { type: 'INSTAGRAM_BUSINESS', label: 'Contas comerciais do Instagram' },
  { type: 'INSTAGRAM_CREATOR', label: 'Contas de criador do Instagram' },
  { type: 'TIKTOK_PROFILE', label: 'Perfis do TikTok' },
  { type: 'YOUTUBE_CHANNEL', label: 'Canais do YouTube' },
];

export function groupCandidates(candidates: GrantCandidate[]) {
  return CANDIDATE_GROUPS.map((group) => ({
    ...group,
    items: candidates.filter((c) => c.type === group.type),
  })).filter((group) => group.items.length > 0);
}

/** Por que o item não pode ser escolhido (CON-01.4, CON-02.4, CON-03.2, CON-03.3). */
export function unavailableReason(candidate: GrantCandidate): string | null {
  switch (candidate.availability) {
    case 'AVAILABLE':
      return null;
    case 'CONNECTED_HERE':
      return 'Já conectada nesta sub-conta';
    case 'CONNECTED_ELSEWHERE':
      return candidate.elsewhereLocationName
        ? `Já conectada na sub-conta ${candidate.elsewhereLocationName}`
        : 'Já conectada em outra sub-conta';
    case 'NOT_SUPPORTED':
      return candidate.reasonLabel ?? 'Este tipo de conta não pode ser conectado';
  }
}

/**
 * Uma conta da seleção. `reason` desabilita e explica; `note` só informa (o item continua
 * escolhível).
 */
export function CandidateItem({
  candidate,
  checked,
  disabled,
  reason,
  note,
  onChange,
}: {
  candidate: GrantCandidate;
  checked: boolean;
  disabled: boolean;
  reason: string | null;
  note?: string;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  const initials = candidate.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');
  const detail = reason ?? note;

  return (
    <li>
      <label
        htmlFor={id}
        className={cn(
          'flex items-center gap-3 px-4 py-3',
          reason ? 'cursor-not-allowed text-muted-foreground' : 'cursor-pointer hover:bg-secondary/50',
        )}
      >
        <input
          id={id}
          type="checkbox"
          className="size-4 shrink-0 accent-primary"
          checked={checked}
          disabled={disabled || reason !== null}
          aria-describedby={detail ? `${id}-reason` : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        {candidate.pictureUrl ? (
          // Cópia no storage do sistema, nunca o CDN da rede (CON-04.4).
          <img
            src={candidate.pictureUrl}
            alt=""
            className={cn('size-9 rounded-full border object-cover', reason && 'grayscale')}
          />
        ) : (
          <span
            aria-hidden
            className="grid size-9 place-items-center rounded-full bg-secondary text-xs font-semibold text-muted-foreground"
          >
            {initials}
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className={cn('truncate font-medium', !reason && 'text-foreground')}>{candidate.name}</span>
            {candidate.username && (
              <span className="truncate text-muted-foreground">@{candidate.username}</span>
            )}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <PlatformIcon platform={candidate.platform} className="size-3.5" />
            {PLATFORM_LABELS[candidate.platform]}
          </span>
          {detail && (
            <span
              id={`${id}-reason`}
              className={cn('mt-0.5 block text-xs', reason ? 'text-warning' : 'text-muted-foreground')}
            >
              {detail}
            </span>
          )}
        </span>
      </label>
    </li>
  );
}

/** Tempo restante dos 30 min da seleção (CON-01.8). `role="timer"` não é anunciado a cada segundo. */
export function Countdown({ expiresAt, onExpire }: { expiresAt: string; onExpire: () => void }) {
  const end = Date.parse(expiresAt);
  const [now, setNow] = useState(() => Date.now());
  const left = Math.max(0, end - now);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (left === 0) onExpire();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left === 0]);

  const minutes = Math.floor(left / 60_000);
  const seconds = Math.floor((left % 60_000) / 1000);
  return (
    <p
      className={cn(
        'flex items-center gap-1.5 text-sm',
        minutes < 5 ? 'text-warning' : 'text-muted-foreground',
      )}
    >
      <Clock aria-hidden className="size-4" />
      <span role="timer" aria-label={`Tempo para concluir: ${minutes} min ${seconds} s`} className="tabular">
        {String(minutes).padStart(2, '0')}:{String(seconds).padStart(2, '0')}
      </span>
      <span>para concluir</span>
    </p>
  );
}
