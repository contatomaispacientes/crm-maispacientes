import { useState } from 'react';
import { useLocation } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ChevronDown,
  CircleCheck,
  CircleOff,
  Ellipsis,
  Info,
  Link2,
  Loader,
  Plus,
  RotateCw,
  Send,
  TriangleAlert,
  Unlink,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  PLATFORM_LABELS,
  type HistoryImportView,
  type SocialAccountDto,
  type SocialAccountStatus,
  type SocialAuthProvider,
} from '@crmsociais/shared';
import { FormError, Notice } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { EmptyState, QueryStates } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useCurrentLocation } from '@/features/location/location-context';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { formatDate } from '@/lib/format';
import { pick, useListParams } from '@/lib/list-params';
import { useCan } from '@/lib/permissions';
import {
  HistoryImportLine,
  ImportAllAccountsButton,
  ImportHistoryButton,
  useHistoryImports,
} from '@/features/history/import-history';
import { isHistoryImportActive } from '@/features/history/history-api';
import { cn } from '@/lib/utils';
import { connectionsApi, connectionsKeys } from './connections-api';
import { DisconnectDialog } from './disconnect-dialog';
import { InvitesTab } from './invites-tab';
import { ACCOUNT_TYPE_LABEL, CONNECT_OPTIONS, validityLabel } from './labels';
import { leaveForConsent, noticeFromState, type ConnectionNotice } from './oauth-return';
import { PlatformIcon } from './platform-icon';

const STATUS: Record<
  SocialAccountStatus,
  { label: string; icon: typeof CircleCheck; tone: 'success' | 'warning' | 'neutral' }
> = {
  ACTIVE: { label: 'Conectada', icon: CircleCheck, tone: 'success' },
  NEEDS_REAUTH: { label: 'Precisa reconectar', icon: TriangleAlert, tone: 'warning' },
  DISCONNECTED: { label: 'Desconectada', icon: CircleOff, tone: 'neutral' },
};

/** Contas conectadas da sub-conta (CON-04, CON-01.1, CON-02.2). */
export function AccountsPage() {
  const location = useCurrentLocation();
  const can = useCan();
  const locationId = location?.id ?? '';
  const archived = location?.status === 'ARCHIVED';
  // OWNER/ADMIN atuam como MANAGER; EDITOR e VIEWER só leem (CON-04.5).
  const canManage = can('SOCIAL_ACCOUNTS_MANAGE') && !archived;
  // Importar o histórico das redes (HIS-01.7): OWNER, ADMIN e MANAGER; ver o andamento, METRICS_VIEW.
  const history = { canImport: can('HISTORY_IMPORT') && !archived, canView: can('METRICS_VIEW') };

  // A aba Convites só existe para quem gerencia as conexões (CON-09); fica na URL (`?aba=convites`).
  const showInvites = can('SOCIAL_ACCOUNTS_MANAGE');
  const { params, update } = useListParams();
  const tab = showInvites ? pick(params.get('aba'), TABS, 'contas') : 'contas';

  const header = (
    <PageHeader
      title="Contas conectadas"
      description="As redes do cliente que a equipe usa para publicar e medir os posts."
      actions={
        tab === 'contas' &&
        (canManage || history.canImport) && (
          <div className="flex flex-wrap gap-2">
            {history.canImport && <ImportAllAccountsButton locationId={locationId} />}
            {canManage && <ConnectMenu locationId={locationId} />}
          </div>
        )
      }
    />
  );
  const accounts = <AccountsList locationId={locationId} canManage={canManage} history={history} />;

  if (!showInvites) {
    return (
      <>
        {header}
        {archived && <ArchivedNotice />}
        {accounts}
      </>
    );
  }

  return (
    <>
      {header}
      {archived && <ArchivedNotice />}
      <Tabs value={tab} onValueChange={(value) => update({ aba: value }, { aba: 'contas' })}>
        <TabsList aria-label="Seções das contas">
          <TabsTrigger value="contas">
            <Link2 aria-hidden className="size-4" />
            Contas
          </TabsTrigger>
          <TabsTrigger value="convites">
            <Send aria-hidden className="size-4" />
            Convites
          </TabsTrigger>
        </TabsList>
        <TabsContent value="contas">{accounts}</TabsContent>
        <TabsContent value="convites">
          <InvitesTab locationId={locationId} readOnly={archived} />
        </TabsContent>
      </Tabs>
    </>
  );
}

const TABS = ['contas', 'convites'] as const;

function ArchivedNotice() {
  return (
    <div className="mb-4">
      <Notice>Esta sub-conta está arquivada: as contas e os convites ficam só para consulta.</Notice>
    </div>
  );
}

interface HistoryAccess {
  canImport: boolean;
  canView: boolean;
}

function AccountsList({
  locationId,
  canManage,
  history,
}: {
  locationId: string;
  canManage: boolean;
  history: HistoryAccess;
}) {
  // Aviso deixado pelo retorno da rede ou pela seleção (CON-01.5 a CON-01.9, CON-07.2).
  const notice = noticeFromState(useLocation().state);
  const query = useQuery({
    queryKey: connectionsKeys.accounts(locationId),
    queryFn: ({ signal }) => connectionsApi.listAccounts(locationId, signal),
    enabled: Boolean(locationId),
  });
  const imports = useHistoryImports(locationId, history.canView);

  return (
    <>
      {notice && (
        <div className="mb-4">
          <ReturnNotice notice={notice} />
        </div>
      )}

      <div className="rounded-lg border bg-card">
        <QueryStates
          query={query}
          loadingRows={3}
          isEmpty={(data) => data.length === 0}
          empty={
            <EmptyState
              icon={<Link2 aria-hidden className="size-6" />}
              title="Nenhuma conta conectada"
              description={
                canManage
                  ? 'Conecte o Instagram, o Facebook, o TikTok ou o YouTube do cliente para agendar e medir os posts.'
                  : 'Quando alguém da equipe conectar uma rede do cliente, ela aparece aqui.'
              }
              action={canManage ? <ConnectMenu locationId={locationId} /> : undefined}
            />
          }
        >
          {(accounts) => (
            <ul aria-label="Contas" className="divide-y">
              {accounts.map((account) => (
                <AccountRow
                  key={account.id}
                  account={account}
                  locationId={locationId}
                  canManage={canManage}
                  canImport={history.canImport}
                  lastImport={imports.get(account.id) ?? null}
                />
              ))}
            </ul>
          )}
        </QueryStates>
      </div>
    </>
  );
}

function ConnectMenu({ locationId }: { locationId: string }) {
  const providers = useQuery({
    queryKey: connectionsKeys.providers(locationId),
    queryFn: ({ signal }) => connectionsApi.providers(locationId, signal),
    staleTime: 5 * 60_000,
  });
  const start = useMutation({
    mutationFn: (provider: SocialAuthProvider) => connectionsApi.start(locationId, provider),
    onSuccess: ({ authorizeUrl }) => leaveForConsent(authorizeUrl, { kind: 'location', locationId }),
    onError: (error) => toast.error(agencyErrorMessage(error)),
  });
  // Depois do sucesso a página está saindo para a rede: o botão continua ocupado.
  const busy = start.isPending || start.isSuccess;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button disabled={busy}>
          {busy ? <Loader aria-hidden className="animate-spin" /> : <Plus aria-hidden />}
          {busy ? 'Abrindo a rede…' : 'Conectar rede'}
          {!busy && <ChevronDown aria-hidden className="-mr-1 opacity-80" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        {CONNECT_OPTIONS.map((option) => {
          const configured =
            providers.data?.find((item) => item.provider === option.provider)?.configured ?? false;
          return (
            <DropdownMenuItem
              key={option.provider}
              disabled={!configured}
              onSelect={() => start.mutate(option.provider)}
              className="items-start py-2"
            >
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{option.label}</span>
                {option.hint && <span className="block text-xs text-muted-foreground">{option.hint}</span>}
              </span>
              {providers.isPending ? (
                <span className="sr-only">carregando</span>
              ) : (
                !configured && <Badge className="mt-0.5">Em breve</Badge>
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AccountRow({
  account,
  locationId,
  canManage,
  canImport,
  lastImport,
}: {
  account: SocialAccountDto;
  locationId: string;
  canManage: boolean;
  canImport: boolean;
  lastImport: HistoryImportView | null;
}) {
  const status = STATUS[account.status];
  const validity = validityLabel(account.validity);
  const expiring = account.status === 'ACTIVE' && account.needsAttention;
  const reconnect = useMutation({
    mutationFn: () =>
      connectionsApi.reconnect(
        locationId,
        account.id,
        // Só o Instagram escolhe o caminho; refaz o da última conexão.
        account.platform === 'INSTAGRAM' &&
          (account.authProvider === 'META_FACEBOOK' || account.authProvider === 'META_INSTAGRAM')
          ? { provider: account.authProvider }
          : {},
      ),
    onSuccess: ({ authorizeUrl }) => leaveForConsent(authorizeUrl, { kind: 'location', locationId }),
    onError: (error) => toast.error(agencyErrorMessage(error)),
  });
  const reconnecting = reconnect.isPending || reconnect.isSuccess;
  const [disconnecting, setDisconnecting] = useState(false);

  return (
    <li
      data-attention={account.needsAttention || undefined}
      className={cn(
        'grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-3 px-4 py-3.5 sm:grid-cols-[auto_minmax(0,1fr)_auto]',
        account.needsAttention && 'bg-warning-soft/60',
        account.status === 'DISCONNECTED' && 'text-muted-foreground',
      )}
    >
      <Avatar account={account} />

      <div className="min-w-0">
        <p className="flex min-w-0 items-baseline gap-1.5">
          <span
            className={cn('truncate font-semibold', account.status !== 'DISCONNECTED' && 'text-foreground')}
          >
            {account.name}
          </span>
          {account.username && <span className="truncate text-muted-foreground">@{account.username}</span>}
        </p>
        <p className="mt-0.5 flex items-center gap-1.5 text-muted-foreground">
          <PlatformIcon platform={account.platform} className="size-3.5" />
          {PLATFORM_LABELS[account.platform]} · {ACCOUNT_TYPE_LABEL[account.type]}
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Conectada em <time dateTime={account.connectedAt}>{formatDate(account.connectedAt)}</time>{' '}
          {account.connectedBy.kind === 'user'
            ? `por ${account.connectedBy.name}`
            : 'pelo convite do cliente'}
        </p>
      </div>

      <div className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-2 sm:col-span-1 sm:justify-end">
        <div className="flex flex-col items-start gap-1 sm:items-end">
          <Badge tone={status.tone} className="gap-1 py-1">
            <status.icon aria-hidden className="size-3.5" />
            {status.label}
          </Badge>
          {account.status === 'NEEDS_REAUTH' && account.statusReasonLabel && (
            <span className="text-xs text-warning">{account.statusReasonLabel}</span>
          )}
          {validity && account.status !== 'NEEDS_REAUTH' && (
            <span
              className={cn(
                'text-xs tabular',
                expiring ? 'font-medium text-warning' : 'text-muted-foreground',
              )}
            >
              {validity}
            </span>
          )}
        </div>
        {canImport && (
          <ImportHistoryButton
            account={account}
            locationId={locationId}
            running={lastImport !== null && isHistoryImportActive(lastImport)}
          />
        )}
        {canManage && account.needsAttention && (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Reconectar ${account.name}`}
            disabled={reconnecting}
            onClick={() => reconnect.mutate()}
          >
            {reconnecting ? <Loader aria-hidden className="animate-spin" /> : <RotateCw aria-hidden />}
            Reconectar
          </Button>
        )}
        {canManage && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Ações de ${account.name}`}
                disabled={reconnecting}
              >
                <Ellipsis aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {/* CON-07.1, CON-07.3: vale também para a conta desconectada, que volta com o histórico. */}
              <DropdownMenuItem onSelect={() => reconnect.mutate()}>
                <RotateCw aria-hidden />
                Reconectar
              </DropdownMenuItem>
              {account.status !== 'DISCONNECTED' && (
                <DropdownMenuItem onSelect={() => setDisconnecting(true)}>
                  <Unlink aria-hidden />
                  Desconectar
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {lastImport && (
        <HistoryImportLine
          item={lastImport}
          accountName={account.name}
          locationId={locationId}
          canImport={canImport}
        />
      )}
      {disconnecting && (
        <DisconnectDialog account={account} locationId={locationId} onClose={() => setDisconnecting(false)} />
      )}
    </li>
  );
}

function ReturnNotice({ notice }: { notice: ConnectionNotice }) {
  const body = (
    <>
      <span className="block">{notice.message}</span>
      {notice.detail && <span className="mt-0.5 block text-muted-foreground">{notice.detail}</span>}
    </>
  );
  if (notice.tone === 'error') return <FormError>{body}</FormError>;
  return (
    <div
      role="status"
      className={cn(
        'flex gap-2 rounded-md px-3 py-2.5',
        notice.tone === 'success' ? 'bg-success-soft' : 'bg-secondary',
      )}
    >
      {notice.tone === 'success' ? (
        <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
      ) : (
        <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      )}
      <p className="min-w-0">{body}</p>
    </div>
  );
}

function Avatar({ account }: { account: SocialAccountDto }) {
  const initials = account.name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase())
    .join('');
  return (
    <span className="relative">
      {account.avatarUrl ? (
        // A foto vem do storage do sistema, nunca do CDN da rede (CON-04.4).
        <img
          src={account.avatarUrl}
          alt=""
          loading="lazy"
          className={cn(
            'size-10 rounded-full border object-cover',
            account.status === 'DISCONNECTED' && 'grayscale',
          )}
        />
      ) : (
        <span
          aria-hidden
          className="grid size-10 place-items-center rounded-full bg-secondary text-xs font-semibold text-muted-foreground"
        >
          {initials}
        </span>
      )}
      <span
        aria-hidden
        className="absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-full border bg-card text-foreground"
      >
        <PlatformIcon platform={account.platform} className="size-3" />
      </span>
    </span>
  );
}
