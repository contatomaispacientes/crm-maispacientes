import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  NOTIFICATION_GROUP_DESCRIPTIONS,
  NOTIFICATION_GROUP_LABELS,
  NOTIFICATION_GROUPS,
  type NotificationGroup,
  type NotificationPreferencesDto,
} from '@crmsociais/shared';
import { ErrorState, LoadingState } from '@/components/states';
import { ApiError } from '@/lib/http';
import { notificationsApi, notificationsKeys } from './notifications-api';

/**
 * Bloco "Notificações por e-mail" de "Minha conta" (NOT-04.1): um interruptor por grupo, todos
 * ligados no começo. Cada mudança salva na hora; o sino não se desliga.
 */
export function EmailPreferences() {
  const client = useQueryClient();
  const prefs = useQuery({
    queryKey: notificationsKeys.preferences,
    queryFn: ({ signal }) => notificationsApi.preferences(signal),
  });
  const save = useMutation({
    mutationFn: notificationsApi.savePreferences,
    onMutate: async (body) => {
      await client.cancelQueries({ queryKey: notificationsKeys.preferences });
      const previous = client.getQueryData<NotificationPreferencesDto>(notificationsKeys.preferences);
      client.setQueryData<NotificationPreferencesDto>(notificationsKeys.preferences, body);
      return { previous };
    },
    onError: (error, _body, context) => {
      client.setQueryData(notificationsKeys.preferences, context?.previous);
      toast.error(error instanceof ApiError ? error.message : 'Não foi possível salvar. Tente de novo.');
    },
    onSuccess: (data) => {
      client.setQueryData(notificationsKeys.preferences, data);
      toast.success('Preferências de e-mail salvas.');
    },
  });

  const toggle = (group: NotificationGroup, enabled: boolean) => {
    const current = prefs.data?.emailDisabled ?? [];
    const emailDisabled = enabled
      ? current.filter((item) => item !== group)
      : [...current.filter((item) => item !== group), group];
    save.mutate({ emailDisabled });
  };

  return (
    <section aria-labelledby="notificacoes-email" className="rounded-lg border bg-card p-4 md:p-6">
      <h2 id="notificacoes-email" className="text-base font-semibold">
        Notificações por e-mail
      </h2>
      <p className="mt-1 text-muted-foreground">
        Escolha o que também chega no seu e-mail. No sino, tudo continua aparecendo.
      </p>
      <div className="mt-4">
        {prefs.isPending ? (
          <LoadingState rows={4} label="Carregando as preferências…" />
        ) : prefs.isError ? (
          <ErrorState error={prefs.error} onRetry={() => void prefs.refetch()} />
        ) : (
          <ul className="divide-y">
            {NOTIFICATION_GROUPS.map((group) => {
              const id = `notificacao-email-${group.toLowerCase()}`;
              const enabled = !prefs.data.emailDisabled.includes(group);
              return (
                <li key={group} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                  <input
                    id={id}
                    type="checkbox"
                    role="switch"
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                    checked={enabled}
                    disabled={save.isPending}
                    aria-describedby={`${id}-descricao`}
                    onChange={(event) => toggle(group, event.target.checked)}
                  />
                  <span>
                    <label htmlFor={id} className="font-medium">
                      {NOTIFICATION_GROUP_LABELS[group]}
                    </label>
                    <span id={`${id}-descricao`} className="block text-muted-foreground">
                      {NOTIFICATION_GROUP_DESCRIPTIONS[group]}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
