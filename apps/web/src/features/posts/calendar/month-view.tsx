import { useMemo } from 'react';
import { localDate, type CalendarItem, type CalendarResponse } from '@crmsociais/shared';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { dayLabel, postCount, WEEKDAY_SHORT } from './calendar-format';
import { DraggableCard, DropSlot } from './calendar-dnd';
import { PostCard, type AccountNames } from './post-card';
import { CELL_ITEM_ATTR, useCalendarGrid, type GridCell } from './use-calendar-grid';

/** Cards que cabem na célula do dia; o resto vai para o "+N" (CMP-02.3). */
export const MONTH_VISIBLE_CARDS = 3;

/** Espaço do calendário que pode receber um post: o dia (Mês) ou o dia e o minuto (grade). */
export interface CalendarSlot {
  date: string;
  /** Minuto do dia (0–1439) na grade de horas; ausente no Mês. */
  minute?: number;
}

export interface CalendarViewProps {
  /** Datas mostradas, em ordem (42 no Mês, 7 na Semana, 1 no Dia). */
  dates: string[];
  items: CalendarItem[];
  days: CalendarResponse['days'];
  timeZone: string;
  accounts: AccountNames;
  /** Hoje no fuso da sub-conta. */
  today: string;
  postHref: (postId: string) => string;
  /**
   * Enter ou clique num espaço vazio (criar o post ali, CMP-08). Sem a prop, o espaço vazio não
   * reage.
   */
  onActivateEmpty?: (slot: CalendarSlot) => void;
}

/** Posts agrupados pelo dia local no fuso da sub-conta (CMP-01.3), na ordem da API (por horário). */
export function groupByDay(items: CalendarItem[], timeZone: string): Map<string, CalendarItem[]> {
  const byDay = new Map<string, CalendarItem[]>();
  for (const item of items) {
    const day = localDate(new Date(item.at), timeZone);
    const list = byDay.get(day);
    if (list) list.push(item);
    else byDay.set(day, [item]);
  }
  return byDay;
}

/**
 * Visão Mês (CMP-01.1, CMP-02.3, CMP-02.4): 6 semanas a partir do domingo, cada dia com a contagem
 * de `days` (sem o teto de itens), até 3 cards e um "+N" que abre o dia inteiro num popover.
 */
export function MonthView({
  dates,
  month,
  items,
  days,
  timeZone,
  accounts,
  today,
  postHref,
  onActivateEmpty,
}: CalendarViewProps & {
  /** Mês de referência (`AAAA-MM`): os dias de fora aparecem esmaecidos. */
  month: string;
}) {
  const byDay = useMemo(() => groupByDay(items, timeZone), [items, timeZone]);
  const counts = useMemo(() => new Map(days.map((day) => [day.date, day.count])), [days]);
  const startIndex = Math.max(
    0,
    dates.indexOf(today) === -1 ? dates.indexOf(`${month}-01`) : dates.indexOf(today),
  );

  const grid = useCalendarGrid({
    rows: dates.length / 7,
    cols: 7,
    initial: { row: Math.floor(startIndex / 7), col: startIndex % 7 },
    onActivateEmpty:
      onActivateEmpty && ((cell: GridCell) => onActivateEmpty({ date: dates[cell.row * 7 + cell.col]! })),
  });

  const weeks = Array.from({ length: dates.length / 7 }, (_, row) => dates.slice(row * 7, row * 7 + 7));

  return (
    <div role="grid" aria-label="Posts do mês" className="border-t" {...grid.gridProps}>
      <div role="row" className="grid grid-cols-7 border-b bg-secondary/40">
        {WEEKDAY_SHORT.map((name) => (
          <div
            key={name}
            role="columnheader"
            className="px-2 py-1.5 text-xs font-medium text-muted-foreground"
          >
            {name}
          </div>
        ))}
      </div>
      {weeks.map((week, row) => (
        <div key={week[0]} role="row" className="grid grid-cols-7 border-b last:border-b-0">
          {week.map((date, col) => {
            const dayItems = byDay.get(date) ?? [];
            const count = counts.get(date) ?? 0;
            const visible = dayItems.slice(0, MONTH_VISIBLE_CARDS);
            const hidden = dayItems.length - visible.length;
            const outside = !date.startsWith(month);
            const isToday = date === today;
            const itemTabIndex = grid.itemTabIndex(row, col);
            return (
              <DropSlot
                key={date}
                slot={{ date }}
                role="gridcell"
                aria-label={count > 0 ? `${dayLabel(date)}, ${postCount(count)}` : dayLabel(date)}
                aria-current={isToday ? 'date' : undefined}
                className={cn(
                  'flex min-h-32 min-w-0 flex-col gap-1 border-r p-1 outline-none data-creatable:cursor-pointer last:border-r-0 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset',
                  outside && 'bg-secondary/30',
                )}
                {...grid.cellProps(row, col)}
              >
                <div className="flex items-center justify-between gap-1 px-0.5" aria-hidden>
                  <span
                    className={cn(
                      'grid size-6 place-items-center rounded-full text-xs font-medium tabular',
                      outside && 'text-muted-foreground',
                      isToday && 'bg-primary text-primary-foreground',
                    )}
                  >
                    {Number(date.slice(8))}
                  </span>
                  {count > 0 && (
                    <span className="text-[0.6875rem] text-muted-foreground tabular">{postCount(count)}</span>
                  )}
                </div>
                {visible.map((item) => (
                  <DraggableCard
                    key={item.id}
                    item={item}
                    timeZone={timeZone}
                    accounts={accounts}
                    href={postHref(item.id)}
                    tabIndex={itemTabIndex}
                  />
                ))}
                {hidden > 0 && (
                  <Popover>
                    <PopoverTrigger
                      {...{ [CELL_ITEM_ATTR]: '' }}
                      tabIndex={itemTabIndex}
                      aria-label={`Ver mais ${hidden} ${hidden === 1 ? 'post' : 'posts'} de ${dayLabel(date)}`}
                      className="self-start rounded px-1.5 py-0.5 text-xs font-medium text-primary outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                      +{hidden}
                    </PopoverTrigger>
                    <PopoverContent aria-label={dayLabel(date)} className="w-72 p-2">
                      <p className="px-1 pb-2 text-sm font-semibold">{dayLabel(date)}</p>
                      <ul className="flex max-h-96 flex-col gap-1 overflow-y-auto" aria-label="Posts do dia">
                        {dayItems.map((item) => (
                          <li key={item.id} className="flex flex-col">
                            <PostCard
                              item={item}
                              timeZone={timeZone}
                              accounts={accounts}
                              href={postHref(item.id)}
                            />
                          </li>
                        ))}
                      </ul>
                    </PopoverContent>
                  </Popover>
                )}
              </DropSlot>
            );
          })}
        </div>
      ))}
    </div>
  );
}
