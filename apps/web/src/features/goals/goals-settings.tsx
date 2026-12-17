import { useEffect } from 'react';
import { useLocation } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Loader, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  ALERT_LIMITS,
  GOAL_LIMITS,
  GOAL_METRIC_LABELS,
  GOAL_METRICS,
  GoalItem,
  type AlertSettings,
  type GoalMetric,
  type GoalsInput,
  type GoalsResponse,
  z,
} from '@crmsociais/shared';
import { Field, FormError } from '@/components/auth/form-parts';
import { ErrorState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { reportErrorMessage } from '@/features/metrics/report-errors';
import { formatDate } from '@/lib/format';
import { GOALS_SETTINGS_ANCHOR, goalsApi, goalsKeys } from './goals-api';

const numberFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 });
const limitLabel = (value: number) => numberFormat.format(value);

/**
 * Texto do campo → número na unidade da meta, ou nulo se não for um número. Inteiros aceitam o
 * ponto de milhar ("10.000"); a taxa aceita vírgula ou ponto decimal ("3,5").
 */
export function parseGoalTarget(metric: GoalMetric, raw: string): number | null {
  const text = raw.trim().replace(/\s/g, '');
  if (GOAL_LIMITS[metric].decimals === 0) {
    const digits = text.replace(/\./g, '');
    return /^\d+$/.test(digits) ? Number(digits) : null;
  }
  const decimal = text.replace(',', '.');
  return /^\d+(\.\d+)?$/.test(decimal) ? Number(decimal) : null;
}

const targetField = (metric: GoalMetric) =>
  z.string().superRefine((raw, ctx) => {
    if (!raw.trim()) return;
    const target = parseGoalTarget(metric, raw);
    if (target === null) {
      ctx.addIssue({ code: 'custom', message: 'Digite um número.' });
      return;
    }
    const parsed = GoalItem.safeParse({ metric, target });
    if (!parsed.success) ctx.addIssue({ code: 'custom', message: `${parsed.error.issues[0]?.message}.` });
  });

const rangeField = ({ min, max }: { min: number; max: number }, unit: string) => {
  const error = `Use um número inteiro de ${min} a ${max}${unit}.`;
  return z.number({ error }).int({ error }).min(min, { error }).max(max, { error });
};

/** Formulário: um texto por indicador (vazio = sem meta) e os três alertas (MTA-01.1, MTA-03.5). */
const GoalsFormSchema = z.object({
  targets: z.object({
    POSTS: targetField('POSTS'),
    REACH: targetField('REACH'),
    ENGAGEMENT_RATE: targetField('ENGAGEMENT_RATE'),
    FOLLOWER_GROWTH: targetField('FOLLOWER_GROWTH'),
  }),
  alerts: z.object({
    noPostsEnabled: z.boolean(),
    noPostsDays: rangeField(ALERT_LIMITS.noPostsDays, ' dias'),
    engagementDropEnabled: z.boolean(),
    engagementDropPct: rangeField(ALERT_LIMITS.engagementDropPct, '%'),
    goalsBehindEnabled: z.boolean(),
  }) satisfies z.ZodType<AlertSettings>,
});
type GoalsForm = z.infer<typeof GoalsFormSchema>;

function toForm(data: GoalsResponse): GoalsForm {
  const targets = Object.fromEntries(GOAL_METRICS.map((metric) => [metric, ''])) as Record<
    GoalMetric,
    string
  >;
  for (const goal of data.goals) targets[goal.metric] = numberFormat.format(goal.target);
  return { targets, alerts: { ...data.alerts } };
}

function toBody(form: GoalsForm): GoalsInput {
  const goals = GOAL_METRICS.flatMap((metric) => {
    const target = parseGoalTarget(metric, form.targets[metric]);
    return target === null ? [] : [{ metric, target }];
  });
  return { goals, alerts: form.alerts };
}

const hint = (metric: GoalMetric) => {
  const { min, max, decimals } = GOAL_LIMITS[metric];
  return metric === 'ENGAGEMENT_RATE'
    ? `Percentual de ${limitLabel(min)}% a ${limitLabel(max)}%, até ${decimals} casas.`
    : `De ${limitLabel(min)} a ${limitLabel(max)}.`;
};

/**
 * "Metas e alertas" em Configurações (MTA-01.1, MTA-03.5): uma meta mensal por indicador e os
 * três alertas. Só quem tem `REPORTS_MANAGE` salva; os outros veem só leitura (MTA-04.1).
 */
export function GoalsSettingsSection({ locationId, editable }: { locationId: string; editable: boolean }) {
  const query = useQuery({
    queryKey: goalsKeys.settings(locationId),
    queryFn: ({ signal }) => goalsApi.get(locationId, signal),
  });
  // "Editar metas" e "Definir metas" (Estatísticas) chegam com `#metas`: rola até a seção.
  const { hash } = useLocation();
  const loaded = query.isSuccess;
  useEffect(() => {
    if (loaded && hash === `#${GOALS_SETTINGS_ANCHOR}`) {
      document.getElementById(GOALS_SETTINGS_ANCHOR)?.scrollIntoView?.({ block: 'start' });
    }
  }, [loaded, hash]);

  return (
    <section
      id={GOALS_SETTINGS_ANCHOR}
      aria-labelledby="metas-titulo"
      className="scroll-mt-4 rounded-lg border bg-card p-4"
    >
      <h2 id="metas-titulo" className="text-base font-semibold">
        Metas e alertas
      </h2>
      <p className="text-muted-foreground">
        Metas do mês para todas as redes juntas, com os mesmos números das Estatísticas. Deixe em branco o
        indicador sem meta.
      </p>
      {query.isPending ? (
        <LoadingState rows={3} label="Carregando as metas…" />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        // `key`: depois de salvar (ou recarregar), o formulário recomeça do que está no servidor.
        <GoalsSettingsForm
          key={query.data.updatedAt ?? 'padrao'}
          locationId={locationId}
          initial={query.data}
          editable={editable}
        />
      )}
    </section>
  );
}

function GoalsSettingsForm({
  locationId,
  initial,
  editable,
}: {
  locationId: string;
  initial: GoalsResponse;
  editable: boolean;
}) {
  const client = useQueryClient();
  const form = useForm<GoalsForm>({
    resolver: zodResolver(GoalsFormSchema),
    defaultValues: toForm(initial),
  });
  const errors = form.formState.errors;
  const targets = form.watch('targets');
  const alerts = form.watch('alerts');

  const save = useMutation({
    mutationFn: (body: GoalsInput) => goalsApi.save(locationId, body),
    onSuccess: async (data) => {
      client.setQueryData(goalsKeys.settings(locationId), data);
      await client.invalidateQueries({ queryKey: [...goalsKeys.all(locationId), 'progress'] });
      toast.success('Metas e alertas salvos.');
    },
  });

  return (
    <form
      noValidate
      className="mt-3 space-y-5"
      onSubmit={form.handleSubmit((values) => save.mutate(toBody(values)))}
    >
      <FormError>{save.isError && reportErrorMessage(save.error)}</FormError>
      <fieldset disabled={!editable} className="space-y-3">
        <legend className="mb-2 text-sm font-semibold">Metas do mês</legend>
        <div className="grid max-w-3xl gap-x-6 gap-y-3 sm:grid-cols-2">
          {GOAL_METRICS.map((metric) => {
            const label =
              metric === 'ENGAGEMENT_RATE' ? `${GOAL_METRIC_LABELS[metric]} (%)` : GOAL_METRIC_LABELS[metric];
            return (
              <div key={metric} className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <Field
                    label={label}
                    inputMode={GOAL_LIMITS[metric].decimals === 0 ? 'numeric' : 'decimal'}
                    autoComplete="off"
                    placeholder="Sem meta"
                    className="tabular"
                    hint={hint(metric)}
                    error={errors.targets?.[metric]?.message}
                    {...form.register(`targets.${metric}`)}
                  />
                </div>
                {editable && targets[metric].trim() !== '' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="mt-7"
                    onClick={() =>
                      form.setValue(`targets.${metric}`, '', { shouldDirty: true, shouldValidate: true })
                    }
                  >
                    <X aria-hidden />
                    Remover <span className="sr-only">a meta de {GOAL_METRIC_LABELS[metric]}</span>
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      </fieldset>

      <fieldset disabled={!editable} className="space-y-3">
        <legend className="mb-1 text-sm font-semibold">Alertas</legend>
        <p className="text-sm text-muted-foreground">
          Vão para o sino e o e-mail de quem gerencia a sub-conta, dos donos e dos administradores.
        </p>
        <AlertSwitch
          id="alerta-sem-posts"
          label="Sem posts agendados"
          description="Todo dia às 09:00, avisa se não houver posts agendados nos próximos dias (no máximo uma vez por semana)."
          {...form.register('alerts.noPostsEnabled')}
        >
          <Field
            label="Dias à frente"
            type="number"
            inputMode="numeric"
            min={ALERT_LIMITS.noPostsDays.min}
            max={ALERT_LIMITS.noPostsDays.max}
            step={1}
            className="w-24 tabular"
            readOnly={!alerts.noPostsEnabled}
            hint={`De ${ALERT_LIMITS.noPostsDays.min} a ${ALERT_LIMITS.noPostsDays.max} dias.`}
            error={errors.alerts?.noPostsDays?.message}
            {...form.register('alerts.noPostsDays', { valueAsNumber: true })}
          />
        </AlertSwitch>
        <AlertSwitch
          id="alerta-engajamento"
          label="Queda de engajamento"
          description="No dia 1º, avisa se a taxa de engajamento do mês que fechou caiu em relação ao mês anterior (com ao menos 5 posts em cada)."
          {...form.register('alerts.engagementDropEnabled')}
        >
          <Field
            label="Queda mínima (%)"
            type="number"
            inputMode="numeric"
            min={ALERT_LIMITS.engagementDropPct.min}
            max={ALERT_LIMITS.engagementDropPct.max}
            step={1}
            className="w-24 tabular"
            readOnly={!alerts.engagementDropEnabled}
            hint={`De ${ALERT_LIMITS.engagementDropPct.min}% a ${ALERT_LIMITS.engagementDropPct.max}%.`}
            error={errors.alerts?.engagementDropPct?.message}
            {...form.register('alerts.engagementDropPct', { valueAsNumber: true })}
          />
        </AlertSwitch>
        <AlertSwitch
          id="alerta-metas"
          label="Metas abaixo do ritmo"
          description="No dia 20, avisa se alguma meta do mês estiver abaixo do ritmo."
          {...form.register('alerts.goalsBehindEnabled')}
        />
      </fieldset>

      {initial.updatedAt && (
        <p className="text-sm text-muted-foreground">
          Alterado em {formatDate(initial.updatedAt)}
          {initial.updatedBy ? ` por ${initial.updatedBy}` : ''}.
        </p>
      )}
      {editable ? (
        <Button type="submit" disabled={save.isPending} aria-busy={save.isPending}>
          {save.isPending && <Loader aria-hidden className="animate-spin" />}
          Salvar metas e alertas
        </Button>
      ) : (
        <p className="text-muted-foreground">Só quem gerencia os relatórios altera metas e alertas.</p>
      )}
    </form>
  );
}

function AlertSwitch({
  id,
  label,
  description,
  children,
  ...input
}: React.ComponentProps<'input'> & { id: string; label: string; description: string }) {
  return (
    <div className="rounded-md border px-3 py-2.5">
      <div className="flex items-start gap-3">
        <input
          id={id}
          type="checkbox"
          role="switch"
          className="mt-1 size-4 shrink-0 accent-primary"
          aria-describedby={`${id}-descricao`}
          {...input}
        />
        <span>
          <label htmlFor={id} className="font-medium">
            {label}
          </label>
          <span id={`${id}-descricao`} className="block text-sm text-muted-foreground">
            {description}
          </span>
        </span>
      </div>
      {children && <div className="mt-2 pl-7">{children}</div>}
    </div>
  );
}
