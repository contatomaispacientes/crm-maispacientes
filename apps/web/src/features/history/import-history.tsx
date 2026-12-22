import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { History, Loader } from 'lucide-react';
import { toast } from 'sonner';
import {
  HISTORY_IMPORT_DIALOG_NOTE,
  HISTORY_IMPORT_MONTHS,
  HISTORY_IMPORT_MONTHS_DEFAULT,
  HISTORY_IMPORT_POLL_MS,
  HISTORY_IMPORT_STATUS_LABELS,
  type HistoryImportMonths,
  type HistoryImportStatus,
  type HistoryImportView,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { formatDateTime } from '@/lib/format';
import {
  batchSummary,
  historyApi,
  historyErrorMessage,
  historyKeys,
  isHistoryImportActive,
} from './history-api';

const TONE: Readonly<Record<HistoryImportStatus, 'success' | 'warning' | 'neutral'>> = {
  QUEUED: 'neutral',
  RUNNING: 'neutral',
  DONE: 'success',
  PARTIAL: 'warning',
  FAILED: 'warning',
  CANCELED: 'neutral',
};

/**
 * Última importação de cada conta (HIS-01.5). Consulta a cada `HISTORY_IMPORT_POLL_MS` só enquanto
 * alguma está na fila ou importando; falha na leitura não atrapalha a tela de contas.
 */
export function useHistoryImports(locationId: string, enabled: boolean) {
  const query = useQuery({
    queryKey: historyKeys.list(locationId),
    queryFn: ({ signal }) => historyApi.list(locationId, signal),
    enabled: enabled && Boolean(locationId),
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.items.some(isHistoryImportActive) ? HISTORY_IMPORT_POLL_MS : false,
  });
  const byAccount = new Map<string, HistoryImportView>();
  for (const item of query.data?.items ?? []) byAccount.set(item.accountId, item);
  return byAccount;
}

/** Motivo do botão desabilitado em conta que não está `ACTIVE` (HIS-01.1). */
export function importBlockedReason(account: Pick<SocialAccountDto, 'status'>): string | null {
  if (account.status === 'NEEDS_REAUTH') return 'Reconecte a conta para importar o histórico.';
  if (account.status === 'DISCONNECTED') return 'A conta está desconectada: reconecte para importar.';
  return null;
}

/** Escolha do período (HIS-01.1): 3, 6, 12 ou 24 meses, padrão 12, com o aviso de somente leitura. */
function PeriodDialog({
  title,
  description,
  confirmLabel,
  pending,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  pending: boolean;
  onConfirm: (months: HistoryImportMonths) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [months, setMonths] = useState<HistoryImportMonths>(HISTORY_IMPORT_MONTHS_DEFAULT);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader title={title} description={description} />
        <fieldset className="grid gap-1.5">
          <legend className="mb-1.5 font-medium">Período dos posts</legend>
          {HISTORY_IMPORT_MONTHS.map((value) => (
            <label key={value} className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name={`${id}-meses`}
                value={value}
                className="size-4 accent-primary"
                checked={months === value}
                onChange={() => setMonths(value)}
              />
              Últimos {value} meses
            </label>
          ))}
        </fieldset>
        <p className="text-sm text-muted-foreground">{HISTORY_IMPORT_DIALOG_NOTE}.</p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Voltar
          </Button>
          <Button disabled={pending} aria-busy={pending} onClick={() => onConfirm(months)}>
            {pending ? <Loader aria-hidden className="animate-spin" /> : <History aria-hidden />}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Importar histórico" de uma conta (HIS-01.1). Conta fora de `ACTIVE`: desabilitado, com o motivo. */
export function ImportHistoryButton({
  account,
  locationId,
  running,
}: {
  account: SocialAccountDto;
  locationId: string;
  /** Já há importação na fila ou rodando: o botão some e a linha mostra "Cancelar". */
  running: boolean;
}) {
  const reasonId = useId();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const start = useMutation({
    mutationFn: (months: HistoryImportMonths) => historyApi.start(locationId, account.id, { months }),
    onSuccess: async () => {
      setOpen(false);
      toast.success(`Importação do histórico de ${account.name} iniciada.`);
      await client.invalidateQueries({ queryKey: historyKeys.list(locationId) });
    },
    onError: (error) => {
      setOpen(false);
      toast.error(historyErrorMessage(error));
      void client.invalidateQueries({ queryKey: historyKeys.list(locationId) });
    },
  });
  if (running) return null;
  const reason = importBlockedReason(account);

  return (
    <>
      <span className="flex flex-col items-start gap-1 sm:items-end">
        <Button
          variant="outline"
          size="sm"
          disabled={reason !== null}
          aria-describedby={reason ? reasonId : undefined}
          aria-label={`Importar histórico de ${account.name}`}
          onClick={() => setOpen(true)}
        >
          <History aria-hidden />
          Importar histórico
        </Button>
        {reason && (
          <span id={reasonId} className="text-xs text-muted-foreground">
            {reason}
          </span>
        )}
      </span>
      {open && (
        <PeriodDialog
          title={`Importar o histórico de ${account.name}`}
          description="Os posts publicados direto na rede entram no calendário e nas Estatísticas."
          confirmLabel="Importar"
          pending={start.isPending}
          onConfirm={(months) => start.mutate(months)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** "Importar todas": todas as contas `ACTIVE` da sub-conta; as que já importam são puladas (HIS-01.2). */
export function ImportAllAccountsButton({ locationId }: { locationId: string }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const start = useMutation({
    mutationFn: (months: HistoryImportMonths) => historyApi.startAll(locationId, { months }),
    onSuccess: async (result) => {
      setOpen(false);
      toast.success(batchSummary(result));
      await client.invalidateQueries({ queryKey: historyKeys.list(locationId) });
    },
    onError: (error) => {
      setOpen(false);
      toast.error(historyErrorMessage(error));
    },
  });
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <History aria-hidden />
        Importar todas
      </Button>
      {open && (
        <PeriodDialog
          title="Importar o histórico de todas as contas"
          description="Vale para as contas conectadas; as que já estão importando ficam de fora."
          confirmLabel="Importar todas"
          pending={start.isPending}
          onConfirm={(months) => start.mutate(months)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * Andamento da última importação da conta (HIS-01.5): situação, contadores, dias, início e fim, o
 * motivo em `PARTIAL`/`FAILED` e "Cancelar" enquanto roda (HIS-01.6).
 */
export function HistoryImportLine({
  item,
  accountName,
  locationId,
  canImport,
}: {
  item: HistoryImportView;
  accountName: string;
  locationId: string;
  canImport: boolean;
}) {
  const client = useQueryClient();
  const active = isHistoryImportActive(item);
  const cancel = useMutation({
    mutationFn: () => historyApi.cancel(locationId, item.id),
    onSuccess: async () => {
      toast.success('Importação cancelada. O que já tinha sido importado ficou.');
      await client.invalidateQueries({ queryKey: historyKeys.list(locationId) });
    },
    onError: (error) => toast.error(historyErrorMessage(error)),
  });
  const showReason = (item.status === 'PARTIAL' || item.status === 'FAILED') && item.failureMessage;

  return (
    <div
      role="group"
      aria-label={`Histórico de ${accountName}`}
      className="col-span-full flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-secondary/60 px-3 py-2 text-xs"
    >
      <span className="font-medium text-foreground">Histórico:</span>
      <Badge tone={TONE[item.status]} className="gap-1" aria-live="polite">
        {active && <Loader aria-hidden className="size-3 animate-spin" />}
        {HISTORY_IMPORT_STATUS_LABELS[item.status]}
      </Badge>
      <span className="tabular text-muted-foreground">
        {plural(item.postsFound, 'post encontrado', 'posts encontrados')} ·{' '}
        {plural(item.postsImported, 'importado', 'importados')} ·{' '}
        {plural(item.postsSkipped, 'ignorado', 'ignorados')} ·{' '}
        {plural(item.daysImported, 'dia de histórico', 'dias de histórico')}
      </span>
      {item.startedAt && (
        <span className="text-muted-foreground">
          Início <time dateTime={item.startedAt}>{formatDateTime(item.startedAt)}</time>
        </span>
      )}
      {item.finishedAt && (
        <span className="text-muted-foreground">
          Fim <time dateTime={item.finishedAt}>{formatDateTime(item.finishedAt)}</time>
        </span>
      )}
      {showReason && <span className="basis-full text-warning">{item.failureMessage}</span>}
      {active && canImport && (
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          disabled={cancel.isPending}
          aria-label={`Cancelar a importação de ${accountName}`}
          onClick={() => cancel.mutate()}
        >
          {cancel.isPending && <Loader aria-hidden className="animate-spin" />}
          Cancelar
        </Button>
      )}
    </div>
  );
}

/**
 * "Importar histórico de todas as sub-contas" (HIS-01.2), só OWNER e ADMIN: confirma e mostra o
 * resumo de iniciadas e puladas. Usa o período padrão.
 */
export function ImportAgencyHistoryButton() {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => historyApi.startAgency({ months: HISTORY_IMPORT_MONTHS_DEFAULT }),
    onSuccess: (result) => {
      setSummary(batchSummary(result));
      toast.success(batchSummary(result));
    },
    onError: (error) => toast.error(historyErrorMessage(error)),
  });
  const close = () => {
    setOpen(false);
    setSummary(null);
    start.reset();
  };
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <History aria-hidden />
        Importar histórico de todas as sub-contas
      </Button>
      <Dialog open={open} onOpenChange={(next) => !next && close()}>
        <DialogContent>
          <DialogHeader
            title="Importar o histórico de todas as sub-contas?"
            description={`Começa a importação dos últimos ${HISTORY_IMPORT_MONTHS_DEFAULT} meses em todas as contas conectadas das sub-contas ativas. As contas que já estão importando ficam de fora.`}
          />
          <p className="text-sm text-muted-foreground">{HISTORY_IMPORT_DIALOG_NOTE}.</p>
          {summary && (
            <p role="status" className="font-medium">
              {summary}
            </p>
          )}
          <DialogFooter>
            {summary ? (
              <Button onClick={close}>Fechar</Button>
            ) : (
              <>
                <Button variant="outline" onClick={close}>
                  Voltar
                </Button>
                <Button disabled={start.isPending} aria-busy={start.isPending} onClick={() => start.mutate()}>
                  {start.isPending ? (
                    <Loader aria-hidden className="animate-spin" />
                  ) : (
                    <History aria-hidden />
                  )}
                  Importar
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
