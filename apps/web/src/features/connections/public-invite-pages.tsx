import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, type UseMutationResult } from '@tanstack/react-query';
import { ArrowLeft, Check, CircleCheck, Info, Loader, LockKeyhole } from 'lucide-react';
import {
  PLATFORM_LABELS,
  PROVIDER_PLATFORMS,
  SOCIAL_PLATFORMS,
  type GrantCandidate,
  type InviteCapability,
  type OAuthStartResult,
  type PublicConnectedAccount,
  type PublicInvite,
  type SocialAuthProvider,
  type SocialPlatform,
} from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { ErrorState, LoadingState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/http';
import { APP_NAME, useDocumentTitle } from '@/lib/use-document-title';
import { cn } from '@/lib/utils';
import { CandidateItem, Countdown, groupCandidates } from './candidate-list';
import { ACCOUNT_TYPE_LABEL, CONNECT_OPTIONS, plural } from './labels';
import {
  GRANT_EXPIRED_NOTICE,
  leaveForConsent,
  noticeFromState,
  type ConnectionNotice,
} from './oauth-return';
import { PlatformIcon } from './platform-icon';
import { forgetInviteToken, publicInviteApi, readInviteToken, takeInviteToken } from './public-invite-api';

/** Mensagem única para inexistente, vencido, revogado ou incompleto (CON-10.4). */
export const INVALID_INVITE_MESSAGE = 'Este link não é válido. Peça um novo link à agência.';

const CAPABILITY_LABEL: Record<InviteCapability, string> = {
  PUBLISH: 'Publicar posts nas contas que você escolher',
  READ_METRICS: 'Ler as métricas dos posts e das contas',
};

const PUBLIC_ERRORS: Record<string, string> = {
  RATE_LIMITED: 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.',
  PROVIDER_NOT_CONFIGURED: 'Esta rede ainda não está disponível. Fale com a agência.',
  PLATFORM_NOT_IN_INVITE: 'Esta rede não faz parte do convite.',
  SERVICE_UNAVAILABLE: 'O serviço está indisponível agora. Tente de novo em instantes.',
};

const hasCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code;

/** Texto de erro para o cliente: sem termos internos (sub-conta, papéis). */
function publicErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'Não foi possível falar com o servidor. Verifique a conexão e tente de novo.';
  }
  if (error.code === 'ACCOUNT_TYPE_NOT_SUPPORTED') return error.message;
  return PUBLIC_ERRORS[error.code] ?? 'Algo deu errado. Tente de novo em instantes.';
}

/** Layout próprio, sem menu nem sessão (CON-10.1, NF7): utilizável a 375 px. */
function PublicLayout({
  title,
  description,
  agencyName,
  children,
}: {
  title: string;
  description?: ReactNode;
  agencyName?: string;
  children?: ReactNode;
}) {
  useDocumentTitle(title);
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center bg-sidebar px-4 text-sidebar-foreground md:px-8">
        <span className="truncate text-[0.9375rem] font-semibold">{agencyName ?? APP_NAME}</span>
      </header>
      <main className="flex flex-1 justify-center px-4 py-6 sm:py-10">
        <div className="h-fit w-full max-w-lg sm:rounded-lg sm:border sm:bg-card sm:p-8">
          <h1 className="text-xl font-semibold tracking-tight text-balance">{title}</h1>
          {description && <p className="mt-1 text-muted-foreground">{description}</p>}
          {children && <div className="mt-6">{children}</div>}
        </div>
      </main>
    </div>
  );
}

function InvalidInvite() {
  useEffect(() => forgetInviteToken(), []);
  return <PublicLayout title="Link inválido" description={INVALID_INVITE_MESSAGE} />;
}

function NoticeBox({ notice }: { notice: ConnectionNotice }) {
  const body = (
    <>
      <span className="block">{notice.message}</span>
      {notice.detail && <span className="mt-0.5 block text-muted-foreground">{notice.detail}</span>}
    </>
  );
  if (notice.tone === 'error') return <FormError>{body}</FormError>;
  return (
    <div role="status" className="flex gap-2 rounded-md bg-secondary px-3 py-2.5">
      <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0">{body}</p>
    </div>
  );
}

/** Nome do botão de cada provedor, conforme as redes do convite que ele atende. */
function providerLabel(provider: SocialAuthProvider, platforms: SocialPlatform[]) {
  const covered = PROVIDER_PLATFORMS[provider].filter((p) => platforms.includes(p));
  if (provider === 'META_FACEBOOK') {
    if (covered.length === 2) return { label: 'Facebook e Instagram', hint: 'Entrar com o Facebook' };
    if (covered[0] === 'INSTAGRAM') {
      return { label: 'Instagram pelo Facebook', hint: 'Instagram vinculado a uma Página' };
    }
    return { label: 'Facebook', hint: 'Entrar com o Facebook' };
  }
  const option = CONNECT_OPTIONS.find((item) => item.provider === provider);
  const hint: Record<SocialAuthProvider, string | undefined> = {
    META_FACEBOOK: undefined,
    META_INSTAGRAM: 'Conta profissional sem Página',
    TIKTOK: 'Entrar com o TikTok',
    GOOGLE: 'Entrar com o Google',
  };
  return { label: option?.label ?? provider, hint: hint[provider] };
}

/** `/conectar`: o cliente vê o convite e escolhe a rede (CON-10.1, CON-10.2, CON-10.3, CON-10.4). */
export function PublicInvitePage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [token, setToken] = useState(() => takeInviteToken(location.hash));
  const notice = noticeFromState(location.state);

  useEffect(() => {
    // Um link novo colado na mesma aba troca o token; depois ele sai da barra de endereço e do
    // histórico assim que é guardado na aba.
    if (!location.hash) return;
    setToken(takeInviteToken(location.hash));
    void navigate(
      { pathname: location.pathname, search: location.search },
      { replace: true, state: location.state },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.hash]);

  if (!token) return <InvalidInvite />;
  return <InviteOverview key={token} token={token} notice={notice} />;
}

function InviteOverview({ token, notice }: { token: string; notice: ConnectionNotice | null }) {
  const invite = useQuery({
    // O token só existe em memória e no `sessionStorage`; a chave separa um convite de outro.
    queryKey: ['public-invite', token],
    queryFn: () => publicInviteApi.inspect(token),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const start = useMutation({
    mutationFn: (provider: SocialAuthProvider) => publicInviteApi.start(token, provider),
    onSuccess: ({ authorizeUrl }) => leaveForConsent(authorizeUrl, { kind: 'invite' }),
  });

  if (hasCode(invite.error, 'INVITE_INVALID') || hasCode(start.error, 'INVITE_INVALID')) {
    return <InvalidInvite />;
  }
  if (invite.isPending) {
    return (
      <PublicLayout title="Conectar suas redes">
        <LoadingState rows={3} label="Conferindo o convite…" />
      </PublicLayout>
    );
  }
  if (invite.isError) {
    return (
      <PublicLayout title="Conectar suas redes">
        <ErrorState
          error={new Error(publicErrorMessage(invite.error))}
          onRetry={() => void invite.refetch()}
        />
      </PublicLayout>
    );
  }

  return <InviteDetails invite={invite.data} notice={notice} start={start} />;
}

function InviteDetails({
  invite,
  notice,
  start,
}: {
  invite: PublicInvite;
  notice: ConnectionNotice | null;
  start: UseMutationResult<OAuthStartResult, Error, SocialAuthProvider>;
}) {
  const busy = start.isPending || start.isSuccess;
  const platforms = SOCIAL_PLATFORMS.filter((p) => invite.platforms.includes(p));
  const providers = CONNECT_OPTIONS.map((o) => o.provider).filter((p) => invite.providers.includes(p));
  const soon = platforms.filter(
    (p) =>
      !providers.some((provider) => (PROVIDER_PLATFORMS[provider] as readonly SocialPlatform[]).includes(p)),
  );

  return (
    <PublicLayout
      agencyName={invite.agencyName}
      title={`Conectar as redes de ${invite.locationName}`}
      description={`A ${invite.agencyName} pediu acesso a estas redes para cuidar dos posts. Você entra direto na rede: a agência não vê a sua senha.`}
    >
      <div className="space-y-6">
        {notice && <NoticeBox notice={notice} />}

        <section aria-labelledby="pode-fazer">
          <h2 id="pode-fazer" className="font-semibold">
            O que a agência poderá fazer
          </h2>
          <ul className="mt-2 space-y-1.5">
            {invite.capabilities.map((capability) => (
              <li key={capability} className="flex gap-2">
                <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                {CAPABILITY_LABEL[capability]}
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="escolha-rede">
          <h2 id="escolha-rede" className="font-semibold">
            Escolha a rede para entrar
          </h2>
          <p className="mt-0.5 text-muted-foreground">
            Redes liberadas: {platforms.map((p) => PLATFORM_LABELS[p]).join(', ')}.
          </p>
          <ul className="mt-3 space-y-2">
            {providers.map((provider) => {
              const { label, hint } = providerLabel(provider, platforms);
              const first =
                PROVIDER_PLATFORMS[provider].find((p) => platforms.includes(p)) ??
                PROVIDER_PLATFORMS[provider][0];
              const pending = busy && start.variables === provider;
              return (
                <li key={provider}>
                  <Button
                    variant="outline"
                    size="lg"
                    className="h-auto w-full justify-start py-3 text-left whitespace-normal"
                    disabled={busy}
                    aria-busy={pending}
                    onClick={() => start.mutate(provider)}
                  >
                    {pending ? (
                      <Loader aria-hidden className="animate-spin" />
                    ) : (
                      <PlatformIcon platform={first} className="size-5" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-foreground">
                        {pending ? 'Abrindo a rede…' : label}
                      </span>
                      {hint && (
                        <span className="block text-xs font-normal text-muted-foreground">{hint}</span>
                      )}
                    </span>
                  </Button>
                </li>
              );
            })}
            {soon.map((platform) => (
              <li
                key={platform}
                className="flex items-center gap-2 rounded-md border border-dashed px-4 py-3 text-muted-foreground"
              >
                <PlatformIcon platform={platform} className="size-5" />
                <span className="flex-1">{PLATFORM_LABELS[platform]}</span>
                <Badge>Em breve</Badge>
              </li>
            ))}
          </ul>
          {start.isError && (
            <div className="mt-3">
              <FormError>{publicErrorMessage(start.error)}</FormError>
            </div>
          )}
        </section>

        <p className="flex gap-2 text-xs text-muted-foreground">
          <LockKeyhole aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          Você pode remover o acesso a qualquer momento nas configurações de apps conectados da rede.
        </p>
      </div>
    </PublicLayout>
  );
}

/** Motivo para o cliente: sem nome de outra sub-conta (CON-10.3, design Regra 9.6). */
function clientReason(candidate: GrantCandidate): { reason: string | null; note?: string } {
  switch (candidate.availability) {
    case 'AVAILABLE':
      return { reason: null };
    case 'CONNECTED_HERE':
      return { reason: null, note: 'Já conectada. Escolher de novo renova o acesso.' };
    case 'CONNECTED_ELSEWHERE':
      return { reason: 'Já conectada em outro cliente da agência' };
    case 'NOT_SUPPORTED':
      return { reason: candidate.reasonLabel ?? 'Este tipo de conta não pode ser conectado' };
  }
}

type ConflictDetails = { accounts?: Array<{ externalId?: unknown }> };

/** `/conectar/selecionar/:grantId`: o cliente escolhe as contas (CON-10.2, CON-10.5). */
export function PublicSelectPage() {
  const token = readInviteToken();
  if (!token) return <InvalidInvite />;
  return <PublicSelect token={token} />;
}

function PublicSelect({ token }: { token: string }) {
  const { grantId = '' } = useParams();
  const navigate = useNavigate();
  const backWith = (notice: ConnectionNotice) =>
    navigate('/conectar', { replace: true, state: { connectionNotice: notice } });

  const query = useQuery({
    queryKey: ['public-candidates', grantId],
    queryFn: () => publicInviteApi.candidates(token, grantId),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [conflict, setConflict] = useState<string | null>(null);

  const leaveFor = hasCode(query.error, 'OAUTH_GRANT_EXPIRED')
    ? GRANT_EXPIRED_NOTICE
    : hasCode(query.error, 'NOT_FOUND')
      ? { tone: 'error' as const, message: 'Não encontramos esta autorização. Conecte de novo.' }
      : null;
  useEffect(() => {
    if (leaveFor) backWith(leaveFor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaveFor?.message]);

  const confirm = useMutation({
    mutationFn: (externalIds: string[]) => publicInviteApi.confirm(token, grantId, externalIds),
    onSuccess: (accounts) =>
      navigate('/conectar/concluido', { replace: true, state: { connected: accounts } }),
    onError: (error) => {
      if (hasCode(error, 'OAUTH_GRANT_EXPIRED')) backWith(GRANT_EXPIRED_NOTICE);
      if (hasCode(error, 'ACCOUNT_ALREADY_CONNECTED')) {
        const details = (error as ApiError).details as ConflictDetails | undefined;
        const ids = new Set(
          (details?.accounts ?? [])
            .map((item) => item.externalId)
            .filter((id): id is string => typeof id === 'string'),
        );
        setSelected((current) => new Set([...current].filter((id) => !ids.has(id))));
        const names = query.data?.candidates.filter((c) => ids.has(c.externalId)).map((c) => c.name) ?? [];
        setConflict(
          `${names.length > 0 ? names.join(', ') : 'Uma das contas'} já está conectada em outro cliente da agência. ` +
            'Desmarcamos; confirme as outras ou fale com a agência.',
        );
        void query.refetch();
      }
    },
  });

  const groups = useMemo(() => groupCandidates(query.data?.candidates ?? []), [query.data]);
  const busy = confirm.isPending || confirm.isSuccess;

  if (hasCode(query.error, 'INVITE_INVALID') || hasCode(confirm.error, 'INVITE_INVALID')) {
    return <InvalidInvite />;
  }

  function toggle(externalId: string, checked: boolean) {
    setConflict(null);
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(externalId);
      else next.delete(externalId);
      return next;
    });
  }

  const handledError =
    confirm.isError &&
    !hasCode(confirm.error, 'ACCOUNT_ALREADY_CONNECTED') &&
    !hasCode(confirm.error, 'OAUTH_GRANT_EXPIRED');

  return (
    <PublicLayout
      title="Escolha as contas"
      description="Marque as contas que a agência vai usar para publicar e medir os posts."
    >
      {query.isPending || leaveFor ? (
        <LoadingState rows={3} label="Carregando as contas…" />
      ) : query.isError ? (
        <ErrorState error={new Error(publicErrorMessage(query.error))} onRetry={() => void query.refetch()} />
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (selected.size > 0) confirm.mutate([...selected]);
          }}
          className="space-y-5"
        >
          <Countdown expiresAt={query.data.expiresAt} onExpire={() => backWith(GRANT_EXPIRED_NOTICE)} />
          {groups.map((group) => (
            <fieldset key={group.type} className="rounded-lg border bg-card">
              <legend className="sr-only">{group.label}</legend>
              <p aria-hidden className="border-b px-4 py-2.5 text-xs font-semibold text-muted-foreground">
                {group.label}
              </p>
              <ul className="divide-y">
                {group.items.map((candidate) => {
                  const { reason, note } = clientReason(candidate);
                  return (
                    <CandidateItem
                      key={`${candidate.platform}:${candidate.externalId}`}
                      candidate={candidate}
                      checked={selected.has(candidate.externalId)}
                      disabled={busy}
                      reason={reason}
                      note={note}
                      onChange={(checked) => toggle(candidate.externalId, checked)}
                    />
                  );
                })}
              </ul>
            </fieldset>
          ))}

          {conflict && <FormError>{conflict}</FormError>}
          {handledError && <FormError>{publicErrorMessage(confirm.error)}</FormError>}

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              size="lg"
              disabled={busy}
              onClick={() => navigate('/conectar', { replace: true })}
            >
              <ArrowLeft aria-hidden />
              Voltar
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
    </PublicLayout>
  );
}

function connectedFromState(state: unknown): PublicConnectedAccount[] | null {
  const list = (state as { connected?: unknown } | null)?.connected;
  if (!Array.isArray(list) || list.length === 0) return null;
  const valid = list.filter(
    (item): item is PublicConnectedAccount =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as PublicConnectedAccount).name === 'string' &&
      (SOCIAL_PLATFORMS as readonly string[]).includes((item as PublicConnectedAccount).platform) &&
      (item as PublicConnectedAccount).type in ACCOUNT_TYPE_LABEL,
  );
  return valid.length > 0 ? valid : null;
}

/** `/conectar/concluido`: confirmação com as contas conectadas (CON-10.6). */
export function PublicDonePage() {
  const { state } = useLocation();
  const connected = connectedFromState(state);
  if (!connected) return <Navigate to="/conectar" replace />;

  return (
    <PublicLayout
      title="Pronto, contas conectadas"
      description="A agência já foi avisada e pode começar a cuidar dos posts."
    >
      <ul aria-label="Contas conectadas" className="divide-y rounded-lg border">
        {connected.map((account, index) => (
          <li
            key={`${account.platform}:${account.name}:${index}`}
            className="flex items-center gap-3 px-4 py-3"
          >
            <CircleCheck aria-hidden className="size-5 shrink-0 text-success" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-foreground">{account.name}</span>
              <span className={cn('mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground')}>
                <PlatformIcon platform={account.platform} className="size-3.5" />
                {PLATFORM_LABELS[account.platform]} · {ACCOUNT_TYPE_LABEL[account.type]}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-muted-foreground">
        Pode fechar esta página. Se quiser conectar outra rede liberada no convite, volte ao início.
      </p>
      <ConnectAnother />
    </PublicLayout>
  );
}

function ConnectAnother() {
  const navigate = useNavigate();
  return (
    <Button
      variant="outline"
      size="lg"
      className="mt-4 w-full sm:w-auto"
      onClick={() => navigate('/conectar')}
    >
      <ArrowLeft aria-hidden />
      Conectar outra rede
    </Button>
  );
}
