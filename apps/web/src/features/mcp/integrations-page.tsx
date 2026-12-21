import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plug, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { mcpConnectorUrl, type McpAuthorizationDto } from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { EmptyState, QueryStates } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { formatDateTime } from '@/lib/format';
import { CopyButton } from './copy-button';
import { mcpApi, mcpKeys } from './mcp-api';

/** Endereço do conector nesta instalação (seção 3.1). */
export const connectorUrl = () => mcpConnectorUrl(window.location.origin);

/** Agência → Integrações (MCP-01.7): o conector do Claude e as conexões da agência. */
export function IntegrationsPage() {
  return (
    <>
      <PageHeader title="Integrações" description="Ferramentas externas conectadas à agência." />
      <div className="space-y-6">
        <ClaudeConnectorSection />
        <ClaudeConnectionsSection />
      </div>
    </>
  );
}

function ClaudeConnectorSection() {
  const url = connectorUrl();
  return (
    <section aria-labelledby="claude-titulo" className="rounded-lg border bg-card p-4">
      <h2 id="claude-titulo" className="text-base font-semibold">
        Claude
      </h2>
      <p className="text-muted-foreground">
        Com o conector, o Claude da agência vê as sub-contas, envia mídia e cria rascunhos e posts agendados.
        Ele não aprova nem publica na hora.
      </p>
      <div className="mt-3 flex max-w-2xl gap-2">
        <Input
          readOnly
          aria-label="Endereço do conector"
          value={url}
          className="h-10 min-w-0 flex-1 font-mono text-xs"
          onFocus={(event) => event.currentTarget.select()}
        />
        <CopyButton getText={() => url} announce="Endereço copiado." />
      </div>
      <h3 className="mt-4 font-medium">Como conectar</h3>
      <ol className="mt-1.5 list-decimal space-y-1 pl-5">
        <li>No Claude, abra Configurações → Conectores.</li>
        <li>Clique em "Adicionar conector personalizado".</li>
        <li>Cole o endereço acima e salve.</li>
        <li>Clique em "Conectar", entre no CRM e autorize. Só donos e administradores autorizam.</li>
      </ol>
    </section>
  );
}

function ClaudeConnectionsSection() {
  const [revoking, setRevoking] = useState<McpAuthorizationDto | null>(null);
  const query = useQuery({
    queryKey: mcpKeys.authorizations,
    queryFn: ({ signal }) => mcpApi.listAuthorizations(signal),
  });

  return (
    <section aria-labelledby="conexoes-titulo" className="rounded-lg border bg-card">
      <div className="p-4 pb-3">
        <h2 id="conexoes-titulo" className="text-base font-semibold">
          Conexões do Claude
        </h2>
        <p className="text-muted-foreground">
          Cada conexão vale para todas as sub-contas. Revogar desconecta aquele Claude na hora.
        </p>
      </div>
      <QueryStates
        query={query}
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<Plug aria-hidden className="size-6" />}
            title="Nenhuma conexão ainda"
            description="Adicione o conector no Claude e autorize para ele aparecer aqui."
          />
        }
      >
        {(data) => (
          <Table>
            <caption className="sr-only">Conexões do Claude</caption>
            <THead>
              <tr>
                <Th>Cliente</Th>
                <Th>Quem autorizou</Th>
                <Th>Conectada em</Th>
                <Th>Último uso</Th>
                <Th className="text-right">Ações</Th>
              </tr>
            </THead>
            <TBody>
              {data.items.map((item) => (
                <tr key={item.id}>
                  <Td className="font-medium">{item.clientName}</Td>
                  <Td>{item.authorizedBy.name}</Td>
                  <Td className="whitespace-nowrap tabular-nums">{formatDateTime(item.createdAt)}</Td>
                  <Td className="whitespace-nowrap tabular-nums">
                    {item.lastUsedAt ? formatDateTime(item.lastUsedAt) : 'Nunca'}
                  </Td>
                  <Td>
                    <div className="flex justify-end">
                      <Button variant="ghost" size="sm" onClick={() => setRevoking(item)}>
                        <Unplug aria-hidden />
                        Revogar <span className="sr-only">{item.clientName}</span>
                      </Button>
                    </div>
                  </Td>
                </tr>
              ))}
            </TBody>
          </Table>
        )}
      </QueryStates>
      {revoking && <RevokeDialog authorization={revoking} onClose={() => setRevoking(null)} />}
    </section>
  );
}

function RevokeDialog({
  authorization,
  onClose,
}: {
  authorization: McpAuthorizationDto;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const revoke = useMutation({
    mutationFn: () => mcpApi.revokeAuthorization(authorization.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: mcpKeys.authorizations });
      toast.success('Conexão revogada.');
      onClose();
    },
  });
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title={`Revogar a conexão ${authorization.clientName}?`}
        description="O Claude perde o acesso na hora. Para voltar a usar, será preciso conectar e autorizar de novo."
      >
        <FormError>{revoke.isError && agencyErrorMessage(revoke.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Cancelar
            </Button>
          </AlertDialogCancel>
          <Button variant="destructive" size="lg" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
            Revogar
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
