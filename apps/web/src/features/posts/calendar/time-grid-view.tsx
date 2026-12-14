import { useEffect, useLayoutEffect, useMemo, useState, type CSSProperties } from 'react';
import { localDate, zonedParts, type CalendarItem } from '@crmsociais/shared';
import { cn } from '@/lib/utils';
import { dayLabel, minuteLabel, postCount, WEEKDAY_SHORT, weekdayOf } from './calendar-format';
import { groupByDay, type CalendarViewProps } from './month-view';
import { DraggableCard, DropSlot } from './calendar-dnd';
import { useCalendarGrid, type GridCell } from './use-calendar-grid';

/** Linhas de 15 min, de 00:00 a 23:45 (CMP-01.2). */
export const SLOT_MINUTES = 15;
export const SLOTS_PER_DAY = (24 * 60) / SLOT_MINUTES;
/** Altura de uma linha de 15 min; uma hora tem 4. */
const SLOT_PX = 14;
/** Altura do card: uma hora. Posts a menos de uma hora um do outro dividem a largura. */
const CARD_MINUTES = 60;
const SLOTS_PER_HOUR = 60 / SLOT_MINUTES;
/** Sem post no período, o foco e a rolagem começam às 08:00. */
const DEFAULT_ROW = 8 * SLOTS_PER_HOUR;

interface Placed {
  item: CalendarItem;
  /** Minuto do dia no fuso da sub-conta. */
  minute: number;
  lane: number;
  lanes: number;
}

const minuteOfDay = (instant: string | number, timeZone: string) => {
  const parts = zonedParts(new Date(instant), timeZone);
  return parts.hour * 60 + parts.minute;
};

/**
 * Posts de um dia em faixas: cada card ocupa uma hora a partir do horário; os que se sobrepõem
 * dividem a largura da coluna (um grupo de sobrepostos usa o mesmo número de faixas).
 */
export function layoutDay(items: CalendarItem[], timeZone: string): Placed[] {
  const sorted = items
    .map((item) => ({ item, minute: minuteOfDay(item.at, timeZone) }))
    .sort((a, b) => a.minute - b.minute);
  const placed: Placed[] = [];
  let group: Placed[] = [];
  let laneEnds: number[] = [];
  let groupEnd = -1;
  const closeGroup = () => {
    for (const entry of group) entry.lanes = laneEnds.length;
    group = [];
    laneEnds = [];
  };
  for (const { item, minute } of sorted) {
    if (minute >= groupEnd) closeGroup();
    let lane = laneEnds.findIndex((end) => end <= minute);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = minute + CARD_MINUTES;
    const entry: Placed = { item, minute, lane, lanes: 1 };
    group.push(entry);
    placed.push(entry);
    groupEnd = Math.max(groupEnd, minute + CARD_MINUTES);
  }
  closeGroup();
  return placed;
}

/** Relógio que anda de minuto em minuto, para a linha do "agora". */
function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/**
 * Visões Semana e Dia (CMP-01.2): grade de 00h a 23h com linhas de 15 min, cada post posicionado
 * pelo horário no fuso da sub-conta, contagem no cabeçalho de cada dia (de `days`, CMP-02.4) e a
 * linha do "agora" no dia de hoje.
 */
export function TimeGridView({
  dates,
  items,
  days,
  timeZone,
  accounts,
  today,
  postHref,
  onActivateEmpty,
}: CalendarViewProps) {
  const now = useNow();
  const counts = useMemo(() => new Map(days.map((day) => [day.date, day.count])), [days]);
  const placedByDay = useMemo(() => {
    const byDay = groupByDay(items, timeZone);
    return new Map(dates.map((date) => [date, layoutDay(byDay.get(date) ?? [], timeZone)]));
  }, [items, timeZone, dates]);

  const todayCol = dates.indexOf(today);
  const startCol = Math.max(0, todayCol);
  const firstRow = (col: number) => {
    const first = placedByDay.get(dates[col]!)?.[0];
    return first ? Math.floor(first.minute / SLOT_MINUTES) : DEFAULT_ROW;
  };
  const initialRow = firstRow(startCol);
  const initial = useMemo<GridCell>(() => ({ row: initialRow, col: startCol }), [initialRow, startCol]);

  const grid = useCalendarGrid({
    rows: SLOTS_PER_DAY,
    cols: dates.length,
    initial,
    pageRows: SLOTS_PER_HOUR,
    onActivateEmpty:
      onActivateEmpty &&
      ((cell: GridCell) => onActivateEmpty({ date: dates[cell.col]!, minute: cell.row * SLOT_MINUTES })),
  });

  // Abre rolado perto do primeiro post (ou das 08:00), com uma hora de folga acima.
  const { gridRef } = grid;
  useLayoutEffect(() => {
    if (gridRef.current) gridRef.current.scrollTop = Math.max(0, initial.row - SLOTS_PER_HOUR) * SLOT_PX;
  }, [gridRef, initial.row]);

  const nowMinute = todayCol === -1 || localDate(now, timeZone) !== today ? null : minuteOfDay(now, timeZone);
  const columns: CSSProperties = { gridTemplateColumns: `4rem repeat(${dates.length}, minmax(0, 1fr))` };
  const single = dates.length === 1;

  return (
    <div
      role="grid"
      aria-label={single ? `Posts de ${dayLabel(dates[0]!)}` : 'Posts da semana'}
      className="relative max-h-[70vh] overflow-y-auto border-t"
      {...grid.gridProps}
    >
      <div role="row" className="sticky top-0 z-30 grid border-b bg-card" style={columns}>
        <div role="columnheader">
          <span className="sr-only">Horário</span>
        </div>
        {dates.map((date) => {
          const count = counts.get(date) ?? 0;
          const isToday = date === today;
          return (
            <div
              key={date}
              role="columnheader"
              aria-current={isToday ? 'date' : undefined}
              className="flex flex-col items-center border-l px-1 py-1.5"
            >
              <span className="sr-only">
                {count > 0 ? `${dayLabel(date)}, ${postCount(count)}` : dayLabel(date)}
              </span>
              <span aria-hidden className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {WEEKDAY_SHORT[weekdayOf(date)]}
                <span
                  className={cn(
                    'grid size-6 place-items-center rounded-full text-sm font-semibold text-foreground tabular',
                    isToday && 'bg-primary text-primary-foreground',
                  )}
                >
                  {Number(date.slice(8))}
                </span>
              </span>
              <span aria-hidden className="text-[0.6875rem] text-muted-foreground tabular">
                {count > 0 ? postCount(count) : ' '}
              </span>
            </div>
          );
        })}
      </div>
      {Array.from({ length: SLOTS_PER_DAY }, (_, row) => {
        const minute = row * SLOT_MINUTES;
        const label = minuteLabel(minute);
        const hourStart = row % SLOTS_PER_HOUR === 0;
        return (
          <div key={row} role="row" data-time={label} className="grid" style={columns}>
            <div
              role="rowheader"
              className="relative pr-2 text-right text-[0.6875rem] text-muted-foreground tabular"
            >
              {hourStart ? (
                <span className="absolute top-0 right-2 -translate-y-1/2 bg-card px-0.5">{label}</span>
              ) : (
                <span className="sr-only">{label}</span>
              )}
            </div>
            {dates.map((date, col) => {
              const placed = (placedByDay.get(date) ?? []).filter(
                (entry) => Math.floor(entry.minute / SLOT_MINUTES) === row,
              );
              const showNow =
                col === todayCol && nowMinute !== null && Math.floor(nowMinute / SLOT_MINUTES) === row;
              return (
                <DropSlot
                  key={date}
                  slot={{ date, minute }}
                  role="gridcell"
                  aria-label={`${dayLabel(date)}, ${label}`}
                  style={{ height: SLOT_PX }}
                  className={cn(
                    'relative border-l outline-none data-creatable:cursor-pointer focus-visible:z-20 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset',
                    hourStart ? 'border-t border-t-border' : 'border-t border-dashed border-t-border/40',
                  )}
                  {...grid.cellProps(row, col)}
                >
                  {placed.map(({ item, minute: at, lane, lanes }) => (
                    <DraggableCard
                      key={item.id}
                      item={item}
                      timeZone={timeZone}
                      accounts={accounts}
                      href={postHref(item.id)}
                      density="regular"
                      tabIndex={grid.itemTabIndex(row, col)}
                      className="absolute z-10 focus-visible:z-20"
                      style={{
                        top: ((at % SLOT_MINUTES) / SLOT_MINUTES) * SLOT_PX,
                        height: Math.min(CARD_MINUTES / SLOT_MINUTES, SLOTS_PER_DAY - row) * SLOT_PX - 2,
                        left: `calc(${(lane / lanes) * 100}% + 2px)`,
                        width: `calc(${100 / lanes}% - 4px)`,
                      }}
                    />
                  ))}
                  {showNow && (
                    <span
                      aria-hidden
                      data-now-line
                      className="pointer-events-none absolute inset-x-0 z-20 h-0.5 bg-destructive before:absolute before:-top-1 before:-left-1 before:size-2.5 before:rounded-full before:bg-destructive"
                      style={{ top: ((nowMinute % SLOT_MINUTES) / SLOT_MINUTES) * SLOT_PX }}
                    />
                  )}
                </DropSlot>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}
