import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import {
  addDays,
  describeRepeat,
  isoWeekdayOf,
  minuteOfDayOf,
  REPEAT_RULE_MESSAGES,
  repeatRuleProblem,
  WEEKDAY_SHORT_LABELS,
  zonedParts,
  type BestTimesResponse,
  type RepeatRuleData,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { postsApi, postsKeys } from '../posts-api';

const pad = (value: number) => String(value).padStart(2, '0');
const WEEKDAY_NAMES = ['segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado', 'domingo'] as const;

/** Dia e hora de uma sugestão no fuso da sub-conta: `{ date: 'AAAA-MM-DD', time: 'HH:mm' }`. */
export function slotParts(at: string, timeZone: string) {
  const parts = zonedParts(new Date(at), timeZone);
  return {
    date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    time: `${pad(parts.hour)}:${pad(parts.minute)}`,
  };
}

/** Rótulo do chip (LOP-01.3): "ter, 17/12 · 18:00". */
export function slotLabel(at: string, timeZone: string): string {
  const { date, time } = slotParts(at, timeZone);
  const weekday = WEEKDAY_SHORT_LABELS[isoWeekdayOf(new Date(at), timeZone) - 1];
  return `${weekday}, ${date.slice(8, 10)}/${date.slice(5, 7)} · ${time}`;
}

/**
 * Base da sugestão (LOP-01.4): "Baseado em N posts dos últimos 90 dias" somando as contas com
 * histórico, e "padrão da rede" para as contas sem.
 */
export function bestTimesBasis(
  accounts: BestTimesResponse['accounts'],
  nameOf: (accountId: string) => string,
): string {
  const history = accounts.filter((item) => item.source === 'HISTORY');
  const fallback = accounts.filter((item) => item.source === 'DEFAULT');
  const count = history.reduce((sum, item) => sum + item.postCount, 0);
  const posts = `${count} ${count === 1 ? 'post' : 'posts'} dos últimos 90 dias`;
  if (history.length === 0) return 'Baseado no padrão da rede.';
  if (fallback.length === 0) return `Baseado em ${posts}.`;
  return `Baseado em ${posts} e no padrão da rede para ${fallback.map((item) => nameOf(item.accountId)).join(', ')}.`;
}

/**
 * "Sugestões:" do modal de agendar (LOP-01.3 a 01.5): até 3 horários das contas do post, no fuso da
 * sub-conta. Escolher um só preenche dia e hora; nada aparece sem sugestão ou com erro na consulta.
 */
export function BestTimeSuggestions({
  enabled,
  locationId,
  timeZone,
  accountIds,
  accounts,
  date,
  time,
  onPick,
}: {
  enabled: boolean;
  locationId: string;
  timeZone: string;
  accountIds: readonly string[];
  accounts: readonly Pick<SocialAccountDto, 'id' | 'name'>[];
  date: string;
  time: string;
  onPick: (date: string, time: string) => void;
}) {
  const query = useQuery({
    queryKey: postsKeys.bestTimes(locationId, accountIds),
    queryFn: ({ signal }) => postsApi.bestTimes(locationId, accountIds, signal),
    enabled: enabled && accountIds.length > 0,
    staleTime: 60_000,
    retry: false,
  });
  const slots = query.data?.slots ?? [];
  if (!enabled || slots.length === 0) return null;
  const nameOf = (accountId: string) => accounts.find((item) => item.id === accountId)?.name ?? 'Conta';

  return (
    <div className="space-y-1">
      <div
        role="group"
        aria-label="Sugestões de horário"
        aria-describedby="agendar-sugestoes-base"
        className="flex flex-wrap items-center gap-1.5 text-sm"
      >
        <span className="flex items-center gap-1 text-muted-foreground">
          <Sparkles aria-hidden className="size-3.5" />
          Sugestões:
        </span>
        {slots.map((slot) => {
          const parts = slotParts(slot.at, timeZone);
          const selected = parts.date === date && parts.time === time;
          return (
            <Button
              key={slot.at}
              type="button"
              variant={selected ? 'secondary' : 'outline'}
              size="sm"
              className="tabular"
              aria-pressed={selected}
              onClick={() => onPick(parts.date, parts.time)}
            >
              {slotLabel(slot.at, timeZone)}
            </Button>
          );
        })}
      </div>
      <p id="agendar-sugestoes-base" className="text-xs text-muted-foreground">
        {bestTimesBasis(query.data?.accounts ?? [], nameOf)}
      </p>
    </div>
  );
}

/** Estado da seção "Repetir": dias marcados pela pessoa e a data final (`''` = sem fim). */
export interface RepeatState {
  on: boolean;
  picked: readonly number[];
  until: string;
}

export const REPEAT_OFF: RepeatState = { on: false, picked: [], until: '' };

/** Regra efetiva: os dias marcados mais o dia do primeiro horário, que não desmarca (LOP-02.1). */
export function repeatRuleOf(state: RepeatState, at: Date | null, timeZone: string): RepeatRuleData {
  const days = new Set(state.picked);
  if (at) days.add(isoWeekdayOf(at, timeZone));
  return { weekdays: [...days].sort((a, b) => a - b), until: state.until || null };
}

/** Problema local da regra (LOP-02.5), com a mensagem do shared; `null` quando vale. */
export function repeatError(state: RepeatState, at: Date | null, timeZone: string): string | null {
  if (!state.on || !at) return null;
  const problem = repeatRuleProblem(repeatRuleOf(state, at, timeZone), at, timeZone);
  return problem ? REPEAT_RULE_MESSAGES[problem] : null;
}

/**
 * "Repetir" no modal de agendar (LOP-02.1): desligada por padrão; dias de seg a dom (o do horário
 * escolhido marcado e travado), "Até" opcional e o resumo da regra. `disabled` em "Publicar agora".
 */
export function RepeatSection({
  value,
  onChange,
  at,
  date,
  timeZone,
  disabled = false,
}: {
  value: RepeatState;
  onChange: (next: RepeatState) => void;
  at: Date | null;
  date: string;
  timeZone: string;
  disabled?: boolean;
}) {
  const anchor = at ? isoWeekdayOf(at, timeZone) : null;
  const rule = repeatRuleOf(value, at, timeZone);
  const error = repeatError(value, at, timeZone);
  const on = value.on && !disabled;
  const toggleDay = (day: number) =>
    onChange({
      ...value,
      picked: value.picked.includes(day)
        ? value.picked.filter((item) => item !== day)
        : [...value.picked, day],
    });

  return (
    <fieldset className="space-y-3 rounded-md border p-3" disabled={disabled}>
      <legend className="sr-only">Repetir</legend>
      <label className="flex items-center gap-2 font-medium has-disabled:opacity-60">
        <input
          type="checkbox"
          className="size-4 cursor-pointer accent-primary disabled:cursor-not-allowed"
          checked={on}
          aria-describedby={disabled ? 'repetir-indisponivel' : undefined}
          onChange={(event) => onChange({ ...value, on: event.target.checked })}
        />
        Repetir
      </label>
      {disabled && (
        <p id="repetir-indisponivel" className="text-xs text-muted-foreground">
          Para repetir, use “Agendar” e escolha o horário.
        </p>
      )}
      {on && (
        <>
          <div className="space-y-1.5">
            <div role="group" aria-label="Dias da semana" className="flex flex-wrap gap-1">
              {WEEKDAY_SHORT_LABELS.map((label, index) => {
                const day = index + 1;
                const locked = day === anchor;
                const pressed = rule.weekdays.includes(day);
                return (
                  <Button
                    key={day}
                    type="button"
                    size="sm"
                    variant={pressed ? 'default' : 'outline'}
                    className="w-12 px-0"
                    aria-label={WEEKDAY_NAMES[index]}
                    aria-pressed={pressed}
                    disabled={locked}
                    title={locked ? 'Dia do primeiro horário' : undefined}
                    onClick={() => toggleDay(day)}
                  >
                    {label}
                  </Button>
                );
              })}
            </div>
            {anchor && (
              <p className="text-xs text-muted-foreground">
                {`O dia do primeiro horário (${WEEKDAY_NAMES[anchor - 1]}) fica sempre marcado.`}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <label htmlFor="repetir-ate" className="block font-medium">
              Até <span className="font-normal text-muted-foreground">(opcional)</span>
            </label>
            <Input
              id="repetir-ate"
              type="date"
              className="w-44"
              min={date}
              max={addDays(date, 365)}
              value={value.until}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? 'repetir-erro' : 'repetir-resumo'}
              onChange={(event) => onChange({ ...value, until: event.target.value })}
            />
          </div>
          {error ? (
            <p id="repetir-erro" role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : (
            at && (
              <p id="repetir-resumo" aria-live="polite" className="text-sm">
                {describeRepeat(rule, minuteOfDayOf(at, timeZone))}
              </p>
            )
          )}
        </>
      )}
    </fieldset>
  );
}
