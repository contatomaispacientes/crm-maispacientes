import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Plus, Trash2 } from 'lucide-react';
import {
  describeQueueFrequency,
  QUEUE_MIN_REPEAT_DAYS_DEFAULT,
  QUEUE_MIN_REPEAT_DAYS_MAX,
  QUEUE_MIN_REPEAT_DAYS_MIN,
  QUEUE_NAME_MAX,
  QUEUE_SLOTS_MAX,
  QUEUE_SLOTS_MIN,
  z,
  type QueueSettingsInput,
} from '@crmsociais/shared';
import { Field, FormError, SubmitButton } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { QUEUE_WEEKDAYS } from './queue-format';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Mesmas regras do `QueueSettingsBody` (FIL-01.1), com as mensagens da tela. */
const FormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Dê um nome à fila.')
    .max(QUEUE_NAME_MAX, `Use até ${QUEUE_NAME_MAX} caracteres.`),
  slots: z
    .array(z.object({ weekday: z.number().int().min(1).max(7), time: z.string() }))
    .min(QUEUE_SLOTS_MIN, 'Adicione ao menos um horário.')
    .max(QUEUE_SLOTS_MAX, `A fila pode ter no máximo ${QUEUE_SLOTS_MAX} horários por semana.`)
    .superRefine((slots, ctx) => {
      const seen = new Set<string>();
      slots.forEach((slot, index) => {
        if (!TIME.test(slot.time)) {
          ctx.addIssue({ code: 'custom', path: [index, 'time'], message: 'Escolha a hora.' });
          return;
        }
        const key = `${slot.weekday}-${slot.time}`;
        if (seen.has(key)) {
          ctx.addIssue({ code: 'custom', path: [index, 'time'], message: 'Este horário já está na lista.' });
        }
        seen.add(key);
      });
    }),
  recycle: z.boolean(),
  minRepeatDays: z
    .number({ error: 'Informe o intervalo em dias.' })
    .int('Use um número inteiro de dias.')
    .min(
      QUEUE_MIN_REPEAT_DAYS_MIN,
      `Use de ${QUEUE_MIN_REPEAT_DAYS_MIN} a ${QUEUE_MIN_REPEAT_DAYS_MAX} dias.`,
    )
    .max(
      QUEUE_MIN_REPEAT_DAYS_MAX,
      `Use de ${QUEUE_MIN_REPEAT_DAYS_MIN} a ${QUEUE_MIN_REPEAT_DAYS_MAX} dias.`,
    ),
  prioritizeNew: z.boolean(),
});
export type QueueFormValues = z.infer<typeof FormSchema>;

export const NEW_QUEUE_VALUES: QueueFormValues = {
  name: '',
  slots: [{ weekday: 1, time: '09:00' }],
  recycle: true,
  minRepeatDays: QUEUE_MIN_REPEAT_DAYS_DEFAULT,
  prioritizeNew: true,
};

/** Valores do formulário → corpo da api, com os horários em ordem de dia e hora. */
export function toSettingsInput(values: QueueFormValues): QueueSettingsInput {
  return {
    ...values,
    name: values.name.trim(),
    slots: [...values.slots].sort((a, b) => a.weekday - b.weekday || a.time.localeCompare(b.time)),
  };
}

/**
 * Configuração da fila (FIL-01.1, seção 3.6): nome, horários como linhas "dia + hora", resumo
 * de publicações por semana, reciclar, intervalo mínimo e priorizar novos. Sem `onSubmit`, só
 * mostra (VIEWER e EDITOR, FIL-05.1).
 */
export function QueueSettingsForm({
  defaultValues,
  submitLabel,
  pending,
  error,
  nameError,
  onSubmit,
  footer,
}: {
  defaultValues: QueueFormValues;
  submitLabel: string;
  pending: boolean;
  error?: string | false | null;
  /** Erro do servidor no nome (`QUEUE_NAME_TAKEN`). */
  nameError?: string | null;
  onSubmit?: (values: QueueFormValues) => void;
  footer?: React.ReactNode;
}) {
  const readOnly = !onSubmit;
  const form = useForm<QueueFormValues>({ resolver: zodResolver(FormSchema), defaultValues });
  const slots = useFieldArray({ control: form.control, name: 'slots' });
  const { errors } = form.formState;
  const slotCount = form.watch('slots').length;
  const recycle = form.watch('recycle');

  return (
    <form noValidate className="space-y-5" onSubmit={form.handleSubmit((values) => onSubmit?.(values))}>
      <FormError>{error}</FormError>
      <fieldset disabled={readOnly} className="space-y-5">
        <Field
          label="Nome"
          maxLength={QUEUE_NAME_MAX}
          autoComplete="off"
          error={errors.name?.message ?? nameError ?? undefined}
          {...form.register('name')}
        />

        <fieldset className="space-y-2">
          <legend className="mb-1 font-medium">Horários semanais</legend>
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {describeQueueFrequency(slotCount)}
          </p>
          <ul className="space-y-2">
            {slots.fields.map((field, index) => {
              const timeError = errors.slots?.[index]?.time?.message;
              const n = index + 1;
              return (
                <li key={field.id} className="flex flex-wrap items-start gap-2">
                  <div className="w-40">
                    <Select
                      aria-label={`Dia do horário ${n}`}
                      {...form.register(`slots.${index}.weekday`, { valueAsNumber: true })}
                    >
                      {QUEUE_WEEKDAYS.map((day) => (
                        <option key={day.value} value={day.value}>
                          {day.label}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Input
                      type="time"
                      className="w-32"
                      aria-label={`Hora do horário ${n}`}
                      aria-invalid={timeError ? true : undefined}
                      aria-describedby={timeError ? `queue-slot-${field.id}-erro` : undefined}
                      {...form.register(`slots.${index}.time`)}
                    />
                    {timeError && (
                      <p id={`queue-slot-${field.id}-erro`} className="text-sm text-destructive">
                        {timeError}
                      </p>
                    )}
                  </div>
                  {!readOnly && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remover horário ${n}`}
                      disabled={slots.fields.length <= QUEUE_SLOTS_MIN}
                      onClick={() => slots.remove(index)}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {errors.slots?.root?.message || errors.slots?.message ? (
            <p role="alert" className="text-sm text-destructive">
              {errors.slots.root?.message ?? errors.slots.message}
            </p>
          ) : null}
          {!readOnly && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={slotCount >= QUEUE_SLOTS_MAX}
              onClick={() => slots.append({ weekday: 1, time: '09:00' })}
            >
              <Plus aria-hidden />
              Adicionar horário
            </Button>
          )}
        </fieldset>

        <div className="space-y-3">
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-4 accent-primary" {...form.register('recycle')} />
            Reciclar posts já publicados
          </label>
          <Field
            label="Intervalo mínimo entre repetições (dias)"
            type="number"
            inputMode="numeric"
            min={QUEUE_MIN_REPEAT_DAYS_MIN}
            max={QUEUE_MIN_REPEAT_DAYS_MAX}
            className="w-32"
            hint={
              recycle
                ? 'O mesmo post só volta depois deste intervalo.'
                : 'Sem reciclar, cada post sai uma vez só.'
            }
            error={errors.minRepeatDays?.message}
            {...form.register('minRepeatDays', { valueAsNumber: true })}
          />
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-4 accent-primary" {...form.register('prioritizeNew')} />
            Priorizar posts novos
          </label>
        </div>
      </fieldset>

      {(!readOnly || footer) && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {footer}
          {!readOnly && <SubmitButton pending={pending}>{submitLabel}</SubmitButton>}
        </div>
      )}
    </form>
  );
}
