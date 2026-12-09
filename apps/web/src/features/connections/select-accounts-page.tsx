import { useEffect, useId, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Clock, Loader } from 'lucide-react';
import { PLATFORM_LABELS, type GrantCandidate, type SocialAccountType } from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { ErrorState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { ApiError } from '@/lib/http';
import { cn } from '@/lib/utils';
import { connectionsApi, connectionsKeys } from './connections-api';
import { plural } from './labels';
import { CANCELLED_NOTICE, GRANT_EXPIRED_NOTICE, type ConnectionNotice } from './oauth-return';
import { PlatformIcon } from './platform-icon';

/** Grupos da seleção, na ordem em que aparecem (CON-02.3: Página e Instagram separados). */
const GROUPS: ReadonlyArray<{ type: SocialAccountType; label: string }> = [
  { type: 'FACEBOOK_PAGE', label: 'Páginas do Facebook' },
  { type: 'INSTAGRAM_BUSINESS', label: 'Contas comerciais do Instagram' },
  { type: 'INSTAGRAM_CREATOR', label: 'Contas de criador do Instagram' },
  { type: 'TIKTOK_PROFILE', label: 'Perfis do TikTok' },
  { type: 'YOUTUBE_CHANNEL', label: 'Canais do YouTube' },
];

/** Por que o item não pode ser escolhido (CON-01.4, CON-02.4, CON-03.2, CON-03.3). */
function unavailableReason(candidate: GrantCandidate): string | null {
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

const isGrantExpired = (error: unknown) => error instanceof ApiError && error.code === 'OAUTH_GRANT_EXPIRED';

type ConflictDetails = { accounts?: Array<{ externalId?: unknown; locationName?: unknown }> };

/** `/l/:locationId/contas/selecionar/:grantId`: escolher as contas do acesso (CON-01.2, CON-01.3). */
export function SelectAccountsPage() {
  const { locationId = '', grantId = '' } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const accountsPath = `/l/${locationId}/contas`;
  const backWith = (notice: ConnectionNotice) =>
    navigate(accountsPath, { replace: true, state: { connectionNotice: notice } });

  const query = useQuery({
    queryKey: connectionsKeys.candidates(locationId, grantId),
    queryFn: ({ signal }) => connectionsApi.candidates(locationId, grantId, signal),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [conflict, setConflict] = useState<string | null>(null);

  const expired = isGrantExpired(query.error);
  useEffect(() => {
    // CON-01.8: o grant venceu antes de abrir a seleção.
    if (expired) backWith(GRANT_EXPIRED_NOTICE);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expired]);

  const confirm = useMutation({
    mutationFn: (externalIds: string[]) => connectionsApi.confirm(locationId, grantId, externalIds),
    onSuccess: (accounts) => {
      void client.invalidateQueries({ queryKey: connectionsKeys.accounts(locationId) });
      void client.invalidateQueries({ queryKey: connectionsKeys.status(locationId) });
      backWith({
        tone: 'success',
        message: `${plural(accounts.length, 'conta conectada', 'contas conectadas')}.`,
      });
    },
    onError: (error) => {
      if (isGrantExpired(error)) {
        backWith(GRANT_EXPIRED_NOTICE);
        return;
      }
      if (error instanceof ApiError && error.code === 'ACCOUNT_ALREADY_CONNECTED') {
        handleConflict(error.details as ConflictDetails | undefined);
      }
    },
  });

  /** CON-03.2, CON-03.3: desmarca as contas recusadas, explica e recarrega a disponibilidade. */
  function handleConflict(details: ConflictDetails | undefined) {
    const refused = (details?.accounts ?? []).filter(
      (item): item is { externalId: string; locationName?: unknown } => typeof item.externalId === 'string',
    );
    const ids = new Set(refused.map((item) => item.externalId));
    setSelected((current) => new Set([...current].filter((id) => !ids.has(id))));
    const byId = new Map(query.data?.candidates.map((c) => [c.externalId, c.name]));
    const parts = refused.map((item) => {
      const name = byId.get(item.externalId) ?? 'Uma conta';
      return typeof item.locationName === 'string' ? `${name} (na sub-conta ${item.locationName})` : name;
    });
    setConflict(
      `${parts.length > 0 ? parts.join(', ') : 'Uma das contas'} já está conectada em outra sub-conta. ` +
        'Desmarcamos; confirme as outras ou peça para desconectá-la lá antes.',
    );
    void client.invalidateQueries({ queryKey: connectionsKeys.candidates(locationId, grantId) });
  }

  const cancel = useMutation({
    mutationFn: () => connectionsApi.cancelGrant(locationId, grantId),
    // Com ou sem sucesso (já vencido, já cancelado), nada foi criado: volta à lista.
    onSettled: () => backWith(CANCELLED_NOTICE),
  });

  const groups = useMemo(
    () =>
      GROUPS.map((group) => ({
        ...group,
        items: (query.data?.candidates ?? []).filter((c) => c.type === group.type),
      })).filter((group) => group.items.length > 0),
    [query.data],
  );
  const busy = confirm.isPending || confirm.isSuccess || cancel.isPending;

  function toggle(externalId: string, checked: boolean) {
    setConflict(null);
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(externalId);
      else next.delete(externalId);
      return next;
    });
  }

  return (
    <>
      <PageHeader
        title="Escolha as contas"
        description="Marque as contas deste acesso que a equipe vai usar para publicar e medir os posts."
        actions={
          query.data && (
            <Countdown expiresAt={query.data.expiresAt} onExpire={() => backWith(GRANT_EXPIRED_NOTICE)} />
          )
        }
      />

      {query.isPending || expired ? (
        <div className="rounded-lg border bg-card px-4">
          <LoadingState rows={3} label="Carregando as contas…" />
        </div>
      ) : query.isError ? (
        <div className="rounded-lg border bg-card">
          <ErrorState error={query.error} onRetry={() => void query.refetch()} />
          <p className="pb-8 text-center">
            <Link to={accountsPath} className="text-sm underline underline-offset-4">
              Voltar para as contas
            </Link>
          </p>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (selected.size > 0) confirm.mutate([...selected]);
          }}
          className="space-y-5"
        >
          {groups.map((group) => (
            <fieldset key={group.type} className="rounded-lg border bg-card">
              <legend className="sr-only">{group.label}</legend>
              <p aria-hidden className="border-b px-4 py-2.5 text-xs font-semibold text-muted-foreground">
                {group.label}
              </p>
              <ul className="divide-y">
                {group.items.map((candidate) => (
                  <CandidateItem
                    key={`${candidate.platform}:${candidate.externalId}`}
                    candidate={candidate}
                    checked={selected.has(candidate.externalId)}
                    disabled={busy}
                    onChange={(checked) => toggle(candidate.externalId, checked)}
                  />
                ))}
              </ul>
            </fieldset>
          ))}

          {conflict && <FormError>{conflict}</FormError>}
          {confirm.isError && !conflict && !isGrantExpired(confirm.error) && (
            <FormError>{agencyErrorMessage(confirm.error)}</FormError>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="outline" size="lg" disabled={busy} onClick={() => cancel.mutate()}>
              {cancel.isPending ? <Loader aria-hidden className="animate-spin" /> : <ArrowLeft aria-hidden />}
              Cancelar
            </Button>
            <Button
              type="submit"
              size="lg"
              disabled={busy || selected.size === 0}
              aria-busy={confirm.isPending}
            >
              {confirm.isPending && <Loader aria-hidden className="animate-spin" />}
              {selected.size === 0 ? 'Conectar' : `Conectar ${plural(selected.size, 'conta', 'contas')}`}
            </Button>
          </div>
        </form>
      )}
    </>
  );
}

function CandidateItem({
  candidate,
  checked,
  disabled,
  onChange,
}: {
  candidate: GrantCandidate;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  const reason = unavailableReason(candidate);
  const initials = candidate.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');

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
          aria-describedby={reason ? `${id}-reason` : undefined}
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
          {reason && (
            <span id={`${id}-reason`} className="mt-0.5 block text-xs text-warning">
              {reason}
            </span>
          )}
        </span>
      </label>
    </li>
  );
}

/** Tempo restante dos 30 min da seleção (CON-01.8). `role="timer"` não é anunciado a cada segundo. */
function Countdown({ expiresAt, onExpire }: { expiresAt: string; onExpire: () => void }) {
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
