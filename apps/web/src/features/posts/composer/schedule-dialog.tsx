import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, ChevronLeft, ChevronRight, CircleAlert, Loader, Send } from 'lucide-react';
import { toast } from 'sonner';
import {
  addDays,
  fromZonedParts,
  localDate,
  PLATFORM_LABELS,
  zonedParts,
  type PostDetail,
  type RepeatRuleData,
  type ScheduleBodyInput,
  type SocialAccountDto,
} from '@crmsociais/shared';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import {
  dayLabel,
  formatCalendarDate,
  formatTimeIn,
  timezoneLabel,
  WEEKDAY_SHORT,
  weekdayOf,
} from '../calendar/calendar-format';
import { inactiveAccounts, postErrorMessage, postValidationIssues } from '../post-errors';
import { postsApi, postsKeys } from '../posts-api';
import { reconnectPath } from './account-picker';
import { HOUR_PATTERN } from './composer-form';
import { issueCount } from './issues';
import {
  BestTimeSuggestions,
  REPEAT_OFF,
  repeatError,
  repeatRuleOf,
  RepeatSection,
  type RepeatState,
} from './schedule-loop';
import type { ComposerActionContext } from './composer-page';

/** Mesma janela do servidor (AGE-03.2): de agora até 365 dias. */
const MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
const STEP_MINUTES = 5;
const pad = (value: number) => String(value).padStart(2, '0');

/** A ação aberta fica na URL (`?acao=`): salvar troca a versão e remonta o composer. */
type Action = 'agendar' | 'publicar';
const ACTION_PARAM = 'acao';

const MONTHS = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

/** Instante de `AAAA-MM-DD` + `HH:mm` no fuso da sub-conta. */
export function instantOf(date: string, time: string, timeZone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !HOUR_PATTERN.test(time)) return null;
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  return fromZonedParts({ year, month, day, hour, minute }, timeZone);
}

/** Os dois múltiplos de 5 em volta de uma hora fora do passo (09:07 → 09:05 e 09:10). */
export function nearbySteps(time: string): string[] {
  if (!HOUR_PATTERN.test(time)) return [];
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  if (minute % STEP_MINUTES === 0) return [];
  const total = hour * 60 + minute;
  const below = total - (minute % STEP_MINUTES);
  const above = below + STEP_MINUTES;
  return [below, above]
    .filter((value) => value < 24 * 60)
    .map((value) => `${pad(Math.floor(value / 60))}:${pad(value % 60)}`);
}

/** Erro do horário escolhido, com a regra do servidor; `null` quando vale. */
export function scheduleError(at: Date | null, now: Date = new Date()): string | null {
  if (!at) return 'Escolha o dia e a hora no formato HH:mm, de 00:00 a 23:59.';
  if (at.getTime() < now.getTime()) return 'Escolha um horário no futuro.';
  if (at.getTime() > now.getTime() + MAX_AHEAD_MS) return 'O horário pode ser no máximo daqui a um ano.';
  return null;
}

function initialChoice(initial: string | null, timeZone: string) {
  const now = Date.now();
  const future = initial !== null && new Date(initial).getTime() > now;
  // Sem horário futuro: a próxima hora cheia.
  const parts = zonedParts(future && initial ? new Date(initial) : new Date(now + 60 * 60_000), timeZone);
  return {
    date: `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`,
    time: `${pad(parts.hour)}:${pad(future ? parts.minute : 0)}`,
  };
}

/** Grade pequena do mês para escolher o dia (CMP-06.2, CMP-06.3). */
function MonthPicker({
  value,
  min,
  max,
  onChange,
}: {
  value: string;
  min: string;
  max: string;
  onChange: (date: string) => void;
}) {
  const [month, setMonth] = useState(value.slice(0, 7));
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  const first = `${month}-01`;
  const daysInMonth = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const offset = weekdayOf(first);
  const days = Array.from({ length: daysInMonth }, (_, index) => addDays(first, index));
  const shift = (direction: 1 | -1) => {
    const date = new Date(Date.UTC(year, monthNumber - 1 + direction, 1));
    setMonth(`${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`);
  };
  const lastOfMonth = addDays(first, daysInMonth - 1);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Mês anterior"
          disabled={first <= min}
          onClick={() => shift(-1)}
        >
          <ChevronLeft aria-hidden />
        </Button>
        <p className="font-medium" aria-live="polite">
          {MONTHS[monthNumber - 1]} de {year}
        </p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Próximo mês"
          disabled={lastOfMonth >= max}
          onClick={() => shift(1)}
        >
          <ChevronRight aria-hidden />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center" role="group" aria-label="Dia">
        {WEEKDAY_SHORT.map((label) => (
          <span key={label} aria-hidden className="text-xs text-muted-foreground">
            {label}
          </span>
        ))}
        {Array.from({ length: offset }, (_, index) => (
          <span key={`vazio-${index}`} aria-hidden />
        ))}
        {days.map((date) => {
          const selected = date === value;
          return (
            <button
              key={date}
              type="button"
              aria-label={dayLabel(date)}
              aria-pressed={selected}
              disabled={date < min || date > max}
              onClick={() => onChange(date)}
              className={cn(
                'h-9 rounded-md tabular hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40',
                selected && 'bg-primary text-primary-foreground hover:bg-primary',
              )}
            >
              {Number(date.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Modal de agendar e reagendar (CMP-06.2, CMP-06.3), também usado no destino vencido do painel
 * (`onConfirm` recebe o instante em UTC): dia num mês pequeno, hora em 24 h com
 * sugestões de 5 em 5 minutos e o fuso da sub-conta à vista. Conflito avisa sem bloquear (CMP-02.5).
 */
export function ScheduleDialog({
  open,
  onOpenChange,
  title,
  description = 'Um horário para todas as contas do post.',
  locationId,
  timeZone,
  initial,
  accountIds,
  accounts,
  excludePostId,
  pending,
  error,
  bestTimes = false,
  allowRepeat = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  locationId: string;
  timeZone: string;
  initial: string | null;
  accountIds: readonly string[];
  /** Só o nome de cada conta, para o aviso de conflito. */
  accounts: readonly Pick<SocialAccountDto, 'id' | 'name'>[];
  excludePostId?: string;
  pending: boolean;
  error?: ReactNode;
  /** Mostra as sugestões de melhor horário das contas (LOP-01.3). */
  bestTimes?: boolean;
  /** Mostra a seção "Repetir" (LOP-02.1); post que já é de uma série não repete de novo. */
  allowRepeat?: boolean;
  onConfirm: (at: string, repeat?: RepeatRuleData) => void;
}) {
  const start = useMemo(() => initialChoice(initial, timeZone), [initial, timeZone]);
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const [checked, setChecked] = useState(false);
  const [repeat, setRepeat] = useState<RepeatState>(REPEAT_OFF);
  const now = new Date();
  const min = localDate(now, timeZone);
  const max = localDate(now.getTime() + MAX_AHEAD_MS, timeZone);
  const at = instantOf(date, time, timeZone);
  const problem = scheduleError(at, now);
  const suggestions = nearbySteps(time);

  const conflicts = useQuery({
    queryKey: ['post-conflicts', locationId, at?.toISOString(), [...accountIds], excludePostId],
    queryFn: ({ signal }) =>
      postsApi.conflicts(
        locationId,
        { at: at!.toISOString(), accountIds: [...accountIds], excludePostId },
        signal,
      ),
    enabled: open && Boolean(at) && !problem && accountIds.length > 0,
    staleTime: 30_000,
  });
  const nameOf = (accountId: string) => accounts.find((item) => item.id === accountId)?.name ?? 'Conta';

  const repeating = allowRepeat && repeat.on;
  const confirm = () => {
    setChecked(true);
    if (problem || !at) return;
    if (!repeating) return onConfirm(at.toISOString());
    if (repeatError(repeat, at, timeZone)) return;
    onConfirm(at.toISOString(), repeatRuleOf(repeat, at, timeZone));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader title={title} description={description} />
        {/* A chave segue o mês do dia escolhido: uma sugestão em outro mês também troca a grade. */}
        <MonthPicker key={date.slice(0, 7)} value={date} min={min} max={max} onChange={setDate} />
        <div className="space-y-1.5">
          <label htmlFor="agendar-hora" className="block font-medium">
            Hora (24 h)
          </label>
          <Input
            id="agendar-hora"
            list="agendar-hora-sugestoes"
            inputMode="numeric"
            placeholder="HH:mm"
            maxLength={5}
            className="w-28 tabular"
            value={time}
            aria-invalid={checked && Boolean(problem)}
            aria-describedby="agendar-fuso"
            onChange={(event) => setTime(event.target.value)}
          />
          <datalist id="agendar-hora-sugestoes">
            {Array.from({ length: (24 * 60) / STEP_MINUTES }, (_, index) => {
              const minutes = index * STEP_MINUTES;
              const value = `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
              return <option key={value} value={value} />;
            })}
          </datalist>
          {suggestions.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <span className="text-muted-foreground">Ajustar para:</span>
              {suggestions.map((value) => (
                <Button key={value} type="button" variant="outline" size="sm" onClick={() => setTime(value)}>
                  {value}
                </Button>
              ))}
            </div>
          )}
          <p id="agendar-fuso" className="text-xs text-muted-foreground">
            {timezoneLabel(timeZone)}
          </p>
        </div>

        <BestTimeSuggestions
          enabled={open && bestTimes}
          locationId={locationId}
          timeZone={timeZone}
          accountIds={accountIds}
          accounts={accounts}
          date={date}
          time={time}
          onPick={(nextDate, nextTime) => {
            setDate(nextDate);
            setTime(nextTime);
          }}
        />

        {allowRepeat && (
          <RepeatSection value={repeat} onChange={setRepeat} at={at} date={date} timeZone={timeZone} />
        )}

        <p className="text-sm">
          {at && !problem
            ? `${dayLabel(date)} às ${formatTimeIn(at.toISOString(), timeZone)}`
            : `Dia ${formatCalendarDate(date)}`}
        </p>

        {checked && problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}

        {conflicts.data && conflicts.data.length > 0 && (
          <div role="status" className="rounded-md border border-warning/50 p-3 text-sm">
            <p className="flex items-center gap-1.5 font-medium text-warning">
              <CircleAlert aria-hidden className="size-4" />
              Há posts da mesma conta a menos de 60 minutos. Você ainda pode agendar.
            </p>
            <ul className="mt-1 list-disc pl-5">
              {conflicts.data.map((item) => (
                <li key={`${item.postId}:${item.accountId}`}>
                  {nameOf(item.accountId)} às {formatTimeIn(item.at, timeZone)}
                  {item.captionPreview ? `: ${item.captionPreview}` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}

        {error}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button type="button" onClick={confirm} disabled={pending} aria-busy={pending}>
            {pending ? <Loader aria-hidden className="animate-spin" /> : <CalendarClock aria-hidden />}
            {title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Erro do agendamento: contas a reconectar (CMP-06.5), problemas por rede ou a mensagem. */
function ScheduleError({
  error,
  locationId,
  accounts,
}: {
  error: unknown;
  locationId: string;
  accounts: readonly SocialAccountDto[];
}) {
  const inactive = inactiveAccounts(error);
  const issues = postValidationIssues(error);
  const nameOf = (accountId: string) => accounts.find((item) => item.id === accountId)?.name ?? 'Conta';
  return (
    <div role="alert" className="space-y-1 text-sm text-destructive">
      <p>{postErrorMessage(error)}</p>
      {inactive.length > 0 && (
        <>
          <ul className="list-disc pl-5">
            {inactive.map((item) => (
              <li key={item.accountId}>{item.name}</li>
            ))}
          </ul>
          <Link
            to={reconnectPath(locationId)}
            className="font-medium text-primary underline-offset-4 hover:underline"
          >
            Reconectar
          </Link>
        </>
      )}
      {issues.length > 0 && (
        <ul className="list-disc pl-5">
          {issues.flatMap((entry) =>
            entry.issues.map((issue) => (
              <li key={`${entry.accountId}:${issue.field}:${issue.message}`}>
                {nameOf(entry.accountId)}: {issue.message}
              </li>
            )),
          )}
        </ul>
      )}
    </div>
  );
}

/**
 * "Agendar"/"Reagendar" e "Publicar agora" no rodapé do composer, só para MANAGER (CMP-06.1).
 * Salva o post antes de abrir o modal; no sucesso, toast e volta ao calendário no dia do post (CMP-06.6).
 */
export function ScheduleActions({
  context,
  locationId,
  timeZone,
  accounts,
}: {
  context: ComposerActionContext;
  locationId: string;
  timeZone: string;
  accounts: readonly SocialAccountDto[];
}) {
  const can = useCan();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [opening, setOpening] = useState(false);
  const { post, targets, issues, dirty } = context;
  const requested = params.get(ACTION_PARAM);
  const action: Action | null =
    post && (requested === 'agendar' || requested === 'publicar') ? requested : null;

  const close = () =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete(ACTION_PARAM);
        return next;
      },
      { replace: true },
    );

  const schedule = useMutation({
    mutationFn: (body: ScheduleBodyInput) => postsApi.schedule(locationId, post!.id, body),
    onSuccess: (saved: PostDetail, body) => {
      const day = localDate(saved.scheduledAt ? new Date(saved.scheduledAt) : new Date(), timeZone);
      toast.success(
        body.now
          ? 'Post enviado para publicação.'
          : body.repeat
            ? 'Post agendado com repetição.'
            : 'Post agendado.',
      );
      navigate(`/l/${locationId}/calendario?data=${day}`);
      void queryClient.invalidateQueries({ queryKey: postsKeys.all(locationId) });
      void queryClient.invalidateQueries({ queryKey: postsKeys.detail(locationId, saved.id) });
    },
  });
  const { reset } = schedule;
  useEffect(() => {
    if (!action) reset();
  }, [action, reset]);

  if (!can('POSTS_PUBLISH')) return null;

  const blocked = targets.length === 0 || issueCount(issues) > 0;
  const open = async (next: Action) => {
    let id = post?.id;
    if (!post || dirty) {
      setOpening(true);
      const saved = await context.save();
      setOpening(false);
      if (!saved) return;
      id = saved.id;
    }
    navigate(`/l/${locationId}/posts/${id}?${ACTION_PARAM}=${next}`, { replace: true });
  };

  const isDraft = !post || post.status === 'DRAFT';
  // Ocorrência de série não vira outra série (LOP-02.5, `POST_ALREADY_IN_SERIES`).
  const canRepeat = !post?.seriesId;
  const scheduleLabel = isDraft ? 'Agendar' : 'Reagendar';
  const accountIds = targets.map((target) => target.accountId);
  const error = schedule.isError ? (
    <ScheduleError error={schedule.error} locationId={locationId} accounts={accounts} />
  ) : null;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="lg"
        disabled={blocked || opening}
        onClick={() => void open('publicar')}
      >
        <Send aria-hidden />
        Publicar agora
      </Button>
      <Button
        type="button"
        size="lg"
        disabled={blocked || opening}
        aria-busy={opening}
        onClick={() => void open('agendar')}
      >
        {opening ? <Loader aria-hidden className="animate-spin" /> : <CalendarClock aria-hidden />}
        {scheduleLabel}
      </Button>

      {action === 'agendar' && post && (
        <ScheduleDialog
          open
          onOpenChange={(next) => !next && close()}
          title={scheduleLabel}
          locationId={locationId}
          timeZone={timeZone}
          initial={post.scheduledAt ?? post.plannedAt}
          accountIds={accountIds}
          accounts={accounts}
          excludePostId={post.id}
          pending={schedule.isPending}
          error={error}
          bestTimes
          allowRepeat={canRepeat}
          onConfirm={(at, repeat) => schedule.mutate(repeat ? { at, repeat } : { at })}
        />
      )}

      <AlertDialog open={action === 'publicar'} onOpenChange={(next) => !next && close()}>
        <AlertDialogContent
          title="Publicar agora?"
          description="O post sai agora nas contas abaixo, sem esperar horário."
        >
          <ul className="list-disc pl-5" aria-label="Contas de destino">
            {post?.targets
              .filter((target) => target.status !== 'CANCELED')
              .map((target) => (
                <li key={target.id}>
                  {target.accountName} · {PLATFORM_LABELS[target.platform]}
                </li>
              ))}
          </ul>
          {/* "Repetir" não vale com "Publicar agora" (LOP-02.5): fica à vista, desabilitada. */}
          {canRepeat && (
            <RepeatSection
              value={REPEAT_OFF}
              onChange={() => undefined}
              at={null}
              date={localDate(new Date(), timeZone)}
              timeZone={timeZone}
              disabled
            />
          )}
          {error}
          <DialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline">Cancelar</Button>
            </AlertDialogCancel>
            <Button
              disabled={schedule.isPending}
              aria-busy={schedule.isPending}
              onClick={() => schedule.mutate({ now: true })}
            >
              {schedule.isPending ? <Loader aria-hidden className="animate-spin" /> : <Send aria-hidden />}
              Publicar agora
            </Button>
          </DialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
