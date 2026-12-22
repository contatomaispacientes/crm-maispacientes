import { useQuery } from '@tanstack/react-query';
import { ScrollText } from 'lucide-react';
import { AUDIT_ACTIONS, type AuditAction, type LocationDto, type Paginated } from '@crmsociais/shared';
import { Field } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { EmptyState, QueryStates } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { agencyApi } from '@/lib/agency-api';
import { get } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { pick, useListParams } from '@/lib/list-params';

const PAGE_SIZE = 20;

const ACTION_LABEL: Record<AuditAction, string> = {
  'auth.login': 'Login',
  'auth.login_failed': 'Falha de login',
  'auth.logout': 'Saída',
  'auth.refresh_reuse': 'Reuso de sessão detectado',
  'auth.totp_enabled': '2 etapas ativadas',
  'auth.totp_disabled': '2 etapas desativadas',
  'auth.totp_reset': '2 etapas redefinidas',
  'location.created': 'Sub-conta criada',
  'location.updated': 'Sub-conta alterada',
  'location.archived': 'Sub-conta arquivada',
  'location.unarchived': 'Sub-conta reativada',
  'user.invited': 'Convite enviado',
  'user.invite_resent': 'Convite reenviado',
  'user.invite_accepted': 'Convite aceito',
  'user.updated': 'Usuário alterado',
  'user.deactivated': 'Usuário desativado',
  'user.activated': 'Usuário reativado',
  'member.upserted': 'Vínculo definido',
  'member.removed': 'Vínculo removido',
  'asset.uploaded': 'Mídia enviada',
  'asset.deleted': 'Mídia excluída',
  'social_account.connected': 'Conta social conectada',
  'social_account.reconnected': 'Conta social reconectada',
  'social_account.disconnected': 'Conta social desconectada',
  'social_account.needs_reauth': 'Conta social precisa reconectar',
  'connect_invite.created': 'Convite de conexão criado',
  'connect_invite.revoked': 'Convite de conexão revogado',
  'connect_invite.used': 'Convite de conexão usado pelo cliente',
  'post.created': 'Post criado',
  'post.updated': 'Post editado',
  'post.canceled': 'Post cancelado',
  'post.scheduled': 'Post agendado',
  'post.rescheduled': 'Post reagendado',
  'post.deleted': 'Post apagado',
  'post.bulk_action': 'Ação em massa nos posts',
  'post_target.published': 'Post publicado na rede',
  'post_target.failed': 'Publicação falhou',
  'post_target.retrying': 'Nova tentativa de publicação agendada',
  'post_target.held': 'Publicação retida',
  'post_target.released': 'Publicação liberada após reconexão',
  'post_target.retried': 'Nova tentativa manual de publicação',
  'post_target.overdue_resolved': 'Decisão sobre post vencido',
  'post_comment.published': 'Primeiro comentário publicado',
  'post_comment.failed': 'Primeiro comentário falhou',
  'report.settings_updated': 'Envio do relatório mensal configurado',
  'report.sent': 'Relatório mensal enviado',
  'report.failed': 'Envio do relatório mensal falhou',
  'post.approval_submitted': 'Post enviado para aprovação',
  'post.approval_approved': 'Post aprovado',
  'post.approval_changes_requested': 'Ajuste pedido no post',
  'post.approval_sent_to_client': 'Post enviado ao cliente',
  'post.approval_client_approved': 'Post aprovado pelo cliente',
  'post.approval_client_changes_requested': 'Ajuste pedido pelo cliente',
  'post.approval_reset': 'Aprovação reiniciada pela edição',
  'location.approval_mode_changed': 'Modo de aprovação alterado',
  'approval_link.created': 'Link de aprovação criado',
  'approval_link.revoked': 'Link de aprovação revogado',
  'user.notification_preferences_updated': 'Preferências de notificação alteradas',
  'queue.created': 'Fila criada',
  'queue.updated': 'Fila alterada',
  'queue.paused': 'Fila pausada',
  'queue.resumed': 'Fila retomada',
  'queue.deleted': 'Fila apagada',
  'queue.item_added': 'Item adicionado à fila',
  'queue.item_updated': 'Item da fila alterado',
  'queue.item_removed': 'Item removido da fila',
  'queue.reordered': 'Itens da fila reordenados',
  'category.created': 'Categoria criada',
  'category.updated': 'Categoria alterada',
  'category.archived': 'Categoria arquivada',
  'category.unarchived': 'Categoria desarquivada',
  'category.deleted': 'Categoria apagada',
  'tag.created': 'Tag criada',
  'tag.renamed': 'Tag renomeada',
  'tag.deleted': 'Tag apagada',
  'post.labels_changed': 'Categoria ou tags do post alteradas',
  'goals.updated': 'Metas e alertas alterados',
  'mcp.authorized': 'Claude conectado',
  'mcp.revoked': 'Conexão do Claude revogada',
  'mcp.token_reuse_detected': 'Conexão do Claude derrubada por reuso de token',
  'history_import.started': 'Importação do histórico iniciada',
  'history_import.canceled': 'Importação do histórico cancelada',
};
const actionLabel = (action: string) => ACTION_LABEL[action as AuditAction] ?? action;
/** Ação feita pelo conector do Claude (spec 14): o servidor grava `data.via = 'mcp'`. */
const viaClaude = (data: unknown) =>
  typeof data === 'object' && data !== null && (data as { via?: unknown }).via === 'mcp';

/** Auditoria (FND-10.2): filtros por sub-conta, ação e período, todos na URL. */
export function AuditPage() {
  const { params, update, page } = useListParams();
  const action = pick(params.get('acao'), ['', ...AUDIT_ACTIONS] as const, '');
  const from = params.get('de') ?? '';
  const to = params.get('ate') ?? '';
  const locationId = params.get('subconta') ?? '';
  const usuario = params.get('usuario') ?? '';

  const locations = useQuery({
    queryKey: ['locations', 'audit-filter'],
    queryFn: ({ signal }) => get<Paginated<LocationDto>>('/locations', { pageSize: 100 }, signal),
  });
  const query = useQuery({
    queryKey: ['audit-logs', { page, action, from, to, locationId, usuario }],
    queryFn: ({ signal }) =>
      agencyApi.listAuditLogs(
        { page, pageSize: PAGE_SIZE, action, from, to, locationId, userId: usuario },
        signal,
      ),
    placeholderData: (previous) => previous,
  });

  const rangeInvalid = Boolean(from && to && from > to);
  const filtered = Boolean(action || from || to || locationId || usuario);
  const locationName = (id: string | null) =>
    id ? (locations.data?.items.find((item) => item.id === id)?.name ?? 'Outra sub-conta') : 'Agência';

  return (
    <>
      <PageHeader
        title="Auditoria"
        description="Quem fez o quê e quando. Os dias seguem o horário de São Paulo."
      />
      <div className="rounded-lg border bg-card">
        <form
          className="grid gap-3 border-b p-3 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={(event) => event.preventDefault()}
        >
          <div className="space-y-1.5">
            <label htmlFor="f-subconta" className="block font-medium">
              Sub-conta
            </label>
            <Select id="f-subconta" value={locationId} onChange={(e) => update({ subconta: e.target.value })}>
              <option value="">Todas</option>
              {locations.data?.items.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="f-acao" className="block font-medium">
              Ação
            </label>
            <Select id="f-acao" value={action} onChange={(e) => update({ acao: e.target.value })}>
              <option value="">Todas</option>
              {AUDIT_ACTIONS.map((item) => (
                <option key={item} value={item}>
                  {actionLabel(item)}
                </option>
              ))}
            </Select>
          </div>
          <Field
            label="De"
            type="date"
            value={from}
            max={to || undefined}
            onChange={(e) => update({ de: e.target.value })}
          />
          <Field
            label="Até"
            type="date"
            value={to}
            min={from || undefined}
            error={rangeInvalid ? 'A data final precisa ser igual ou posterior à inicial.' : undefined}
            onChange={(e) => update({ ate: e.target.value })}
          />
          {filtered && (
            <div className="sm:col-span-2 lg:col-span-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => update({ acao: '', de: '', ate: '', subconta: '', usuario: '' })}
              >
                Limpar filtros
              </Button>
            </div>
          )}
        </form>
        {rangeInvalid ? (
          <EmptyState title="Período inválido" description="Corrija as datas para ver os registros." />
        ) : (
          <QueryStates
            query={query}
            isEmpty={(data) => data.items.length === 0}
            empty={
              <EmptyState
                icon={<ScrollText aria-hidden className="size-6" />}
                title={filtered ? 'Nenhum registro encontrado' : 'Nenhum registro ainda'}
                description={filtered ? 'Tente outros filtros.' : 'As ações da equipe aparecem aqui.'}
              />
            }
          >
            {(data) => (
              <>
                <Table>
                  <caption className="sr-only">Registros de auditoria</caption>
                  <THead>
                    <tr>
                      <Th>Quando</Th>
                      <Th>Ação</Th>
                      <Th>Quem</Th>
                      <Th>Sub-conta</Th>
                    </tr>
                  </THead>
                  <TBody>
                    {data.items.map((item) => (
                      <tr key={item.id}>
                        <Td className="whitespace-nowrap tabular-nums">{formatDateTime(item.createdAt)}</Td>
                        <Td className="font-medium">
                          {actionLabel(item.action)}
                          {viaClaude(item.data) && (
                            <Badge tone="neutral" className="ml-2">
                              via Claude
                            </Badge>
                          )}
                        </Td>
                        <Td>{item.userName ?? 'Sistema'}</Td>
                        <Td>{locationName(item.locationId)}</Td>
                      </tr>
                    ))}
                  </TBody>
                </Table>
                <Pagination
                  page={data.page}
                  pageSize={data.pageSize}
                  total={data.total}
                  onChange={(next) => update({ pagina: String(next) })}
                />
              </>
            )}
          </QueryStates>
        )}
      </div>
    </>
  );
}
