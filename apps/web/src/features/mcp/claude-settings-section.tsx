import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { buildMcpInstructions, type LocationDetailDto, type SocialPlatform } from '@crmsociais/shared';
import { locationApprovalMode } from '@/features/approvals/location-mode';
import { connectionsApi, connectionsKeys } from '@/features/connections/connections-api';
import { CopyButton } from './copy-button';
import { connectorUrl } from './integrations-page';

/** Redes conectadas (contas não desconectadas), sem repetição, na ordem em que aparecem. */
function connectedPlatforms(accounts: { platform: SocialPlatform; status: string }[]): SocialPlatform[] {
  return [...new Set(accounts.filter((a) => a.status !== 'DISCONNECTED').map((a) => a.platform))];
}

/**
 * Configurações da sub-conta → "Claude" (MCP-04.1): copia as instruções do projeto do Claude
 * daquele cliente, montadas com a função do shared e as contas que já vêm da API.
 */
export function ClaudeSettingsSection({
  location,
  canManageIntegrations,
}: {
  location: LocationDetailDto;
  canManageIntegrations: boolean;
}) {
  const queryClient = useQueryClient();
  const url = connectorUrl();

  const instructions = async () => {
    const accounts = await queryClient.ensureQueryData({
      queryKey: connectionsKeys.accounts(location.id),
      queryFn: ({ signal }) => connectionsApi.listAccounts(location.id, signal),
    });
    return buildMcpInstructions({
      connectorUrl: url,
      location: {
        id: location.id,
        name: location.name,
        timezone: location.timezone,
        approvalMode: locationApprovalMode(location),
      },
      platforms: connectedPlatforms(accounts),
    });
  };

  return (
    <section aria-labelledby="claude-titulo" className="rounded-lg border bg-card p-4">
      <h2 id="claude-titulo" className="text-base font-semibold">
        Claude
      </h2>
      <p className="text-muted-foreground">
        Cole as instruções no projeto do Claude deste cliente. Elas trazem o id da sub-conta, o fuso, a
        aprovação e os limites de cada rede conectada.
      </p>
      <p className="mt-2 text-sm">
        Endereço do conector:{' '}
        <code className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs">{url}</code>
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <CopyButton
          getText={instructions}
          label="Copiar instruções"
          copiedLabel="Instruções copiadas"
          announce="Instruções copiadas."
        />
        {canManageIntegrations && (
          <Link to="/agencia/integracoes" className="text-primary underline-offset-4 hover:underline">
            Conectar o Claude em Agência → Integrações
          </Link>
        )}
      </div>
    </section>
  );
}
