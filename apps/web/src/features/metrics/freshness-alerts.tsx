import { Link } from 'react-router';
import { TriangleAlert } from 'lucide-react';
import {
  METRIC_ALERTS_RECONNECT,
  METRIC_SYNC_MESSAGES,
  PLATFORM_LABELS,
  type MetricsFreshnessAccount,
} from '@crmsociais/shared';

/**
 * Contas filtradas paradas, sem permissão ou precisando reconectar (MET-03.2): nome da conta,
 * motivo em pt-BR e o link para Contas quando a ação é reconectar.
 */
export function FreshnessAlerts({
  accounts,
  accountsHref,
}: {
  accounts: MetricsFreshnessAccount[];
  accountsHref: string;
}) {
  const alerts = accounts.filter((account) => account.alert !== null);
  if (alerts.length === 0) return null;
  return (
    <section
      aria-label="Alertas de atualização"
      className="rounded-lg border border-warning/30 bg-warning-soft px-4 py-3 text-sm"
    >
      <ul className="space-y-1.5">
        {alerts.map((account) => (
          <li key={account.accountId} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <TriangleAlert aria-hidden className="size-4 shrink-0 text-warning" />
            <span className="font-medium">
              {account.name} ({PLATFORM_LABELS[account.platform]}):
            </span>
            <span>{METRIC_SYNC_MESSAGES[account.alert!]}</span>
            {METRIC_ALERTS_RECONNECT.includes(account.alert!) && (
              <Link to={accountsHref} className="font-medium text-primary underline-offset-4 hover:underline">
                Ir para Contas
              </Link>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
