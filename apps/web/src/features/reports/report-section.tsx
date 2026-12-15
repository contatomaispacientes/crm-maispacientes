import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Loader, Plus, Send, X } from 'lucide-react';
import { toast } from 'sonner';
import type { ReportSettingsInput } from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { ErrorState, LoadingState } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { useCan } from '@/lib/permissions';
import { saveBlob } from './download-file';
import { monthLabel, previousMonth, reportMonths } from './report-months';
import {
  REPORT_MAX_RECIPIENTS,
  reportErrorMessage,
  reportsApi,
  reportsKeys,
  validateRecipients,
  type ReportDelivery,
  type ReportSettings,
} from './reports-api';

/**
 * "Relatório mensal" nas Estatísticas (spec 07, seções 3.5 e 3.6): baixar o PDF de um mês,
 * configurar o envio automático e "Enviar agora" (REL-03.1, REL-04.1, REL-04.4, REL-04.5).
 */
export function ReportSection({
  locationId,
  timeZone,
  today,
}: {
  locationId: string;
  timeZone: string;
  /** Dia local da sub-conta (`AAAA-MM-DD`). */
  today: string;
}) {
  const can = useCan();
  const canManage = can('REPORTS_MANAGE');
  const months = reportMonths(today);
  const [month, setMonth] = useState(() => previousMonth(today));
  const [confirmSend, setConfirmSend] = useState(false);
  const monthId = useId();
  const client = useQueryClient();

  const settings = useQuery({
    queryKey: reportsKeys.settings(locationId),
    queryFn: ({ signal }) => reportsApi.settings(locationId, signal),
  });

  const download = useMutation({
    mutationFn: () => reportsApi.downloadMonthly(locationId, month),
    onSuccess: ({ blob, fileName }) => saveBlob(blob, fileName ?? `relatorio-${month}.pdf`),
    onError: (error) => toast.error(reportErrorMessage(error)),
  });

  const send = useMutation({
    mutationFn: () => reportsApi.sendNow(locationId, month),
    onSuccess: () => {
      setConfirmSend(false);
      toast.success(`Relatório de ${monthLabel(month)} na fila de envio.`);
      void client.invalidateQueries({ queryKey: reportsKeys.settings(locationId) });
    },
  });

  return (
    <section aria-labelledby="report-title" className="rounded-lg border bg-card">
      <div className="border-b px-3 py-2.5">
        <h2 id="report-title" className="text-sm font-semibold">
          Relatório mensal
        </h2>
        <p className="text-xs text-muted-foreground">
          PDF com os números do mês, o alcance diário e os 5 posts de maior engajamento (Instagram e
          Facebook).
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-2 p-3">
        <div className="w-56 space-y-1.5">
          <label htmlFor={monthId} className="block text-sm font-medium">
            Mês do relatório
          </label>
          <Select id={monthId} value={month} onChange={(event) => setMonth(event.target.value)}>
            {months.map((value, index) => (
              <option key={value} value={value}>
                {monthLabel(value)}
                {index === 0 ? ' (até hoje)' : ''}
              </option>
            ))}
          </Select>
        </div>
        <Button
          variant="outline"
          disabled={download.isPending}
          aria-busy={download.isPending}
          onClick={() => download.mutate()}
        >
          {download.isPending ? <Loader aria-hidden className="animate-spin" /> : <Download aria-hidden />}
          Baixar PDF
        </Button>
        {canManage && (
          <Button
            variant="outline"
            onClick={() => {
              send.reset();
              setConfirmSend(true);
            }}
          >
            <Send aria-hidden />
            Enviar agora
          </Button>
        )}
      </div>

      <div className="border-t p-3">
        <h3 className="text-sm font-semibold">Envio automático</h3>
        <p className="text-xs text-muted-foreground">Enviado todo dia 1º às 08:00 com o mês anterior.</p>
        {settings.isPending ? (
          <LoadingState rows={2} label="Carregando o envio automático…" />
        ) : settings.isError ? (
          <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
        ) : (
          <>
            <LastDelivery delivery={settings.data.lastDelivery} timeZone={timeZone} />
            {canManage ? (
              // `key`: depois de salvar (ou recarregar), o formulário recomeça do que está no servidor.
              <SettingsForm
                key={settingsKey(settings.data)}
                locationId={locationId}
                initial={settings.data}
              />
            ) : (
              <SettingsReadOnly settings={settings.data} />
            )}
          </>
        )}
      </div>

      {confirmSend && (
        <AlertDialog open onOpenChange={(open) => !open && setConfirmSend(false)}>
          <AlertDialogContent
            title={`Enviar o relatório de ${monthLabel(month)}?`}
            description="O PDF vai por e-mail para os destinos salvos no envio automático. O envio automático do mês não muda."
          >
            <FormError>{send.isError && reportErrorMessage(send.error)}</FormError>
            <DialogFooter>
              <AlertDialogCancel asChild>
                <Button variant="outline" size="lg">
                  Cancelar
                </Button>
              </AlertDialogCancel>
              <Button size="lg" disabled={send.isPending} onClick={() => send.mutate()}>
                {send.isPending && <Loader aria-hidden className="animate-spin" />}
                Enviar
              </Button>
            </DialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}

const settingsKey = (settings: ReportSettings) => `${settings.enabled}:${settings.recipients.join(',')}`;

const dayTime = (iso: string, timeZone: string) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone,
    })
      .formatToParts(new Date(iso))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.day}/${parts.month} às ${parts.hour}:${parts.minute}`;
};

/** "Último envio: <mês> · enviado em DD/MM às HH:MM" (REL-04.3, REL-04.5). */
export function LastDelivery({ delivery, timeZone }: { delivery: ReportDelivery | null; timeZone: string }) {
  let text: string;
  let failed = false;
  if (!delivery) {
    text = 'Nenhum relatório enviado ainda.';
  } else {
    const month = monthLabel(delivery.month.slice(0, 7));
    if (delivery.status === 'SENT' && delivery.sentAt) {
      text = `Último envio: ${month} · enviado em ${dayTime(delivery.sentAt, timeZone)}`;
    } else if (delivery.status === 'FAILED') {
      failed = true;
      text = `Último envio: ${month} · falhou${delivery.failedAt ? ` em ${dayTime(delivery.failedAt, timeZone)}` : ''}`;
    } else {
      text = `Último envio: ${month} · enviando…`;
    }
  }
  return (
    <p data-testid="report-last-delivery" className={`mt-2 text-sm ${failed ? 'text-destructive' : ''}`}>
      {text}
    </p>
  );
}

function SettingsReadOnly({ settings }: { settings: ReportSettings }) {
  return (
    <div className="mt-3 space-y-1 text-sm">
      <p>
        <span className="font-medium">Envio automático: </span>
        {settings.enabled ? 'ligado' : 'desligado'}
      </p>
      {settings.recipients.length > 0 ? (
        <>
          <p className="font-medium">Destinos</p>
          <ul className="list-inside list-disc text-muted-foreground">
            {settings.recipients.map((email) => (
              <li key={email}>{email}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-muted-foreground">Nenhum e-mail de destino.</p>
      )}
    </div>
  );
}

function SettingsForm({ locationId, initial }: { locationId: string; initial: ReportSettings }) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [recipients, setRecipients] = useState<string[]>(
    initial.recipients.length > 0 ? initial.recipients : [''],
  );
  const [errors, setErrors] = useState<{ list?: string; items: (string | undefined)[] }>({ items: [] });
  const baseId = useId();

  const save = useMutation({
    mutationFn: (body: ReportSettingsInput) => reportsApi.saveSettings(locationId, body),
    onSuccess: (data) => {
      client.setQueryData(reportsKeys.settings(locationId), data);
      toast.success('Envio automático salvo.');
    },
  });

  const setAt = (index: number, value: string) =>
    setRecipients((list) => list.map((email, i) => (i === index ? value : email)));
  const removeAt = (index: number) => {
    setRecipients((list) => list.filter((_, i) => i !== index));
    setErrors({ items: [] });
  };

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const filled = recipients.map((email) => email.trim()).filter(Boolean);
    const result = validateRecipients(enabled, recipients);
    setErrors(result.errors);
    if (!result.ok) return;
    save.mutate({ enabled, recipients: filled });
  };

  return (
    <form noValidate onSubmit={onSubmit} className="mt-3 space-y-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          role="switch"
          className="size-4 accent-primary"
          checked={enabled}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        Enviar o relatório por e-mail todo mês
      </label>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">
          E-mails de destino{' '}
          <span className="font-normal text-muted-foreground">(até {REPORT_MAX_RECIPIENTS})</span>
        </legend>
        {recipients.map((email, index) => {
          const id = `${baseId}-${index}`;
          const error = errors.items[index];
          return (
            <div key={index} className="space-y-1">
              <div className="flex items-center gap-2">
                <label htmlFor={id} className="sr-only">
                  E-mail {index + 1}
                </label>
                <Input
                  id={id}
                  type="email"
                  autoComplete="off"
                  placeholder="cliente@exemplo.com"
                  className="max-w-sm"
                  value={email}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${id}-erro` : undefined}
                  onChange={(event) => setAt(index, event.target.value)}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remover o e-mail ${index + 1}`}
                  onClick={() => removeAt(index)}
                >
                  <X aria-hidden />
                </Button>
              </div>
              {error && (
                <p id={`${id}-erro`} className="text-sm text-destructive">
                  {error}
                </p>
              )}
            </div>
          );
        })}
        {errors.list && <p className="text-sm text-destructive">{errors.list}</p>}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={recipients.length >= REPORT_MAX_RECIPIENTS}
          onClick={() => setRecipients((list) => [...list, ''])}
        >
          <Plus aria-hidden />
          Adicionar e-mail
        </Button>
      </fieldset>

      <FormError>{save.isError && reportErrorMessage(save.error)}</FormError>
      <Button type="submit" disabled={save.isPending} aria-busy={save.isPending}>
        {save.isPending && <Loader aria-hidden className="animate-spin" />}
        Salvar
      </Button>
    </form>
  );
}
