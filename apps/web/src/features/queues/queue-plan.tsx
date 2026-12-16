import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CalendarX2, CircleSlash, SkipForward } from 'lucide-react';
import {
  localDate,
  QUEUE_PLAN_SLOT_LABELS,
  zonedParts,
  type QueuePlanResponse,
  type QueuePlanSlot,
} from '@crmsociais/shared';
import { EmptyState, QueryStates } from '@/components/states';
import { formatCalendarDate, formatTimeIn, WEEKDAY_SHORT } from '@/features/posts/calendar/calendar-format';
import { POST_STATUS_LABEL, STATUS_TONE_CLASS } from '@/features/posts/post-labels';
import { cn } from '@/lib/utils';
import { Platforms } from './queue-format';
import { queuesApi, queuesKeys } from './queues-api';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const pad = (value: number) => String(value).padStart(2, '0');

/** `start` da semana como dia local (a api manda `AAAA-MM-DD`; um instante também serve). */
const weekDay = (start: string, timeZone: string) =>
  DATE.test(start) ? start : localDate(new Date(start), timeZone);

/** "Seg 13/01 09:00" no fuso da sub-conta. */
function slotLabel(at: string, timeZone: string): string {
  const p = zonedParts(new Date(at), timeZone);
  const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return `${WEEKDAY_SHORT[weekday]} ${pad(p.day)}/${pad(p.month)} ${formatTimeIn(at, timeZone)}`;
}

/** Próximas 4 semanas da fila (FIL-04.1): preenchido, pulado ou vazio, com link para o post. */
export function QueuePlan({
  locationId,
  queueId,
  timeZone,
}: {
  locationId: string;
  queueId: string;
  timeZone: string;
}) {
  const query = useQuery({
    queryKey: queuesKeys.plan(locationId, queueId),
    queryFn: ({ signal }) => queuesApi.plan(locationId, queueId, signal),
    enabled: Boolean(locationId && queueId),
  });
  return (
    <section aria-labelledby="queue-plan-title" className="space-y-4 rounded-lg border bg-card p-4">
      <div>
        <h2 id="queue-plan-title" className="text-base font-semibold">
          Próximas 4 semanas
        </h2>
        <p className="text-sm text-muted-foreground">
          Cada horário vira um post de verdade no calendário. Apagar um deles pula o horário.
        </p>
      </div>
      <QueryStates
        query={query}
        loadingRows={4}
        isEmpty={(data: QueuePlanResponse) => data.weeks.every((week) => week.slots.length === 0)}
        empty={
          <EmptyState
            icon={<CalendarX2 aria-hidden className="size-6" />}
            title="Nenhum horário nas próximas 4 semanas"
            description="Uma fila pausada não é preenchida. Retome a fila para ver os horários."
          />
        }
      >
        {(data) => (
          <div className="grid gap-4 md:grid-cols-2">
            {data.weeks.map((week) => {
              const tz = data.timezone || timeZone;
              const title = `Semana de ${formatCalendarDate(weekDay(week.start, tz))}`;
              return (
                <section key={week.start} aria-label={title} className="space-y-2">
                  <h3 className="text-sm font-semibold">{title}</h3>
                  {week.slots.length === 0 ? (
                    <p className="text-sm text-muted-foreground">Nenhum horário nesta semana.</p>
                  ) : (
                    <ul className="divide-y rounded-md border">
                      {week.slots.map((slot) => (
                        <SlotRow key={slot.at} slot={slot} locationId={locationId} timeZone={tz} />
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </QueryStates>
    </section>
  );
}

function SlotRow({
  slot,
  locationId,
  timeZone,
}: {
  slot: QueuePlanSlot;
  locationId: string;
  timeZone: string;
}) {
  const when = (
    <time dateTime={slot.at} className="w-28 shrink-0 text-sm font-medium tabular">
      {slotLabel(slot.at, timeZone)}
    </time>
  );
  if (slot.state === 'FILLED' && slot.post) {
    const status = POST_STATUS_LABEL[slot.post.status];
    return (
      <li className="flex items-start gap-3 px-3 py-2">
        {when}
        <div className="min-w-0 flex-1 space-y-1">
          <Link
            to={`/l/${encodeURIComponent(locationId)}/posts/${encodeURIComponent(slot.post.id)}`}
            className="block truncate text-primary hover:underline"
            title={slot.post.excerpt}
          >
            {slot.post.excerpt.trim() || 'Post sem legenda'}
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <Platforms platforms={slot.post.platforms} />
            <span
              className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_TONE_CLASS[status.tone])}
            >
              {status.label}
            </span>
          </div>
        </div>
      </li>
    );
  }
  const Icon = slot.state === 'SKIPPED' ? SkipForward : CircleSlash;
  return (
    <li className="flex items-center gap-3 px-3 py-2 text-muted-foreground">
      {when}
      <span className="flex items-center gap-1.5 text-sm">
        <Icon aria-hidden className="size-4" />
        {QUEUE_PLAN_SLOT_LABELS[slot.state]}
      </span>
    </li>
  );
}
