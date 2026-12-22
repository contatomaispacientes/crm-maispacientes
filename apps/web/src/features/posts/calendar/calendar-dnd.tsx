import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  DndContext,
  KeyboardCode,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type ClientRect,
  type CollisionDetection,
  type DragEndEvent,
  type KeyboardCoordinateGetter,
} from '@dnd-kit/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock } from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_TIMEZONE,
  fromZonedParts,
  localDate,
  zonedParts,
  type CalendarItem,
  type CalendarResponse,
} from '@crmsociais/shared';
import { connectionsApi, connectionsKeys } from '@/features/connections/connections-api';
import { isNativePost } from '@/features/history/native-post';
import { useCurrentLocation } from '@/features/location/location-context';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { postErrorMessage } from '../post-errors';
import { postsApi } from '../posts-api';
import { dayLabel, formatCalendarDate, formatTimeIn, minuteLabel } from './calendar-format';
import type { CalendarSlot } from './month-view';
import { MoveDialog } from './move-dialog';
import { PostCard, type PostCardProps } from './post-card';
import { CELL_ITEM_ATTR } from './use-calendar-grid';

/** Tempo do "Desfazer" depois de soltar (CMP-09.5: pelo menos 5 s). */
export const UNDO_MS = 8_000;
/** Marca o card durante o arrastar: a grade ignora as teclas dele (o sensor de teclado usa as setas). */
export const DRAGGING_ATTR = 'data-dragging';

const slotId = (slot: CalendarSlot) =>
  slot.minute === undefined ? slot.date : `${slot.date}@${slot.minute}`;
const slotLabel = (slot: CalendarSlot) =>
  slot.minute === undefined ? dayLabel(slot.date) : `${dayLabel(slot.date)}, ${minuteLabel(slot.minute)}`;

/**
 * Instante ao soltar (CMP-09.1, 09.2): no Mês, o dia do alvo com a hora local do post; na grade,
 * o dia e o horário do alvo (linhas de 15 min). Tudo no fuso da sub-conta.
 */
export function dropInstant(item: Pick<CalendarItem, 'at'>, slot: CalendarSlot, timeZone: string): Date {
  const [year, month, day] = slot.date.split('-').map(Number) as [number, number, number];
  if (slot.minute === undefined) {
    const { hour, minute } = zonedParts(new Date(item.at), timeZone);
    return fromZonedParts({ year, month, day, hour, minute }, timeZone);
  }
  return fromZonedParts(
    { year, month, day, hour: Math.floor(slot.minute / 60), minute: slot.minute % 60 },
    timeZone,
  );
}

const movedText = (at: string, timeZone: string) =>
  `${formatCalendarDate(localDate(new Date(at), timeZone)).slice(0, 5)} às ${formatTimeIn(at, timeZone)}`;

const inside = (rect: ClientRect, x: number, y: number) =>
  x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;

/**
 * Alvo = o espaço sob o ponteiro; no teclado, o espaço sob o canto do card. Assim um card de uma
 * hora na grade cai no horário em que começa, não no meio.
 */
const slotUnderPoint: CollisionDetection = ({
  droppableContainers,
  droppableRects,
  collisionRect,
  pointerCoordinates,
}) => {
  const point = pointerCoordinates ?? { x: collisionRect.left + 1, y: collisionRect.top + 1 };
  for (const container of droppableContainers) {
    const rect = droppableRects.get(container.id);
    if (rect && inside(rect, point.x, point.y)) {
      return [{ id: container.id, data: { droppableContainer: container, value: 0 } }];
    }
  }
  return [];
};

/** Setas levam o card para o espaço vizinho (dia no Mês; horário ou dia na grade). */
const slotKeyboardCoordinates: KeyboardCoordinateGetter = (event, { context, currentCoordinates }) => {
  const { collisionRect, droppableRects } = context;
  if (!collisionRect) return undefined;
  const x = collisionRect.left + 1;
  const y = collisionRect.top + 1;
  let current: ClientRect | undefined;
  for (const rect of droppableRects.values()) if (inside(rect, x, y)) current = rect;
  if (!current) return undefined;
  const cur = current;
  const overlapsRow = (rect: ClientRect) => rect.top < cur.bottom && rect.bottom > cur.top;
  const overlapsCol = (rect: ClientRect) => rect.left < cur.right && rect.right > cur.left;
  let best: ClientRect | undefined;
  let bestDistance = Infinity;
  for (const rect of droppableRects.values()) {
    let distance: number | null = null;
    switch (event.code) {
      case KeyboardCode.Right:
        if (overlapsRow(rect) && rect.left >= cur.right - 1) distance = rect.left - cur.left;
        break;
      case KeyboardCode.Left:
        if (overlapsRow(rect) && rect.right <= cur.left + 1) distance = cur.left - rect.left;
        break;
      case KeyboardCode.Down:
        if (overlapsCol(rect) && rect.top >= cur.bottom - 1) distance = rect.top - cur.top;
        break;
      case KeyboardCode.Up:
        if (overlapsCol(rect) && rect.bottom <= cur.top + 1) distance = cur.top - rect.top;
        break;
      default:
        return undefined;
    }
    if (distance !== null && distance < bestDistance) {
      best = rect;
      bestDistance = distance;
    }
  }
  if (!best) return undefined;
  event.preventDefault();
  return {
    x: best.left + (currentCoordinates.x - cur.left),
    y: best.top + (currentCoordinates.y - cur.top),
  };
};

interface DragData {
  item: CalendarItem;
}
interface DropData {
  slot: CalendarSlot;
}

/**
 * Engole o clique que o navegador dispara ao soltar o card com o mouse (o card anda com o ponteiro,
 * então o `mouseup` cai no próprio link). O sensor do dnd-kit para a propagação desse clique no
 * `document`, antes do React: o `onClickCapture` do card não chega a rodar e o link seguia a
 * navegação nativa, recarregando a página no post. Aqui o clique é cancelado na `window`, antes.
 */
export function swallowClickAfterDrop(ms = 400): void {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
  };
  window.addEventListener('click', swallow, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), ms);
}

const dragItem = (data: unknown) => (data as DragData | undefined)?.item;
const dropSlot = (data: unknown) => (data as DropData | undefined)?.slot;

interface DndApi {
  /** MANAGER (CMP-09.7): só então os cards arrastam e mostram "Mover para…". */
  enabled: boolean;
  openMove: (item: CalendarItem) => void;
  /** Clique logo depois de soltar não abre o post. */
  suppressClick: () => boolean;
}
const DndApiContext = createContext<DndApi>({
  enabled: false,
  openMove: () => {},
  suppressClick: () => false,
});

type CalendarCache = [readonly unknown[], CalendarResponse | undefined][];

/** Troca o horário do item em todas as consultas do calendário, com a contagem por dia. */
function moveInCache(data: CalendarResponse | undefined, postId: string, at: string, timeZone: string) {
  if (!data) return data;
  const item = data.items.find((entry) => entry.id === postId);
  if (!item) return data;
  const from = localDate(new Date(item.at), timeZone);
  const to = localDate(new Date(at), timeZone);
  const items = data.items
    .map((entry) => (entry.id === postId ? { ...entry, at } : entry))
    .sort((a, b) => a.at.localeCompare(b.at));
  let days = data.days;
  if (from !== to) {
    days = data.days
      .map((day) =>
        day.date === from
          ? { ...day, count: day.count - 1 }
          : day.date === to
            ? { ...day, count: day.count + 1 }
            : day,
      )
      .filter((day) => day.count > 0);
    if (!days.some((day) => day.date === to)) {
      days = [...days, { date: to, count: 1 }].sort((a, b) => a.date.localeCompare(b.date));
    }
  }
  return { ...data, items, days };
}

/**
 * Arrastar para reagendar e "Mover para…" (CMP-09). Envolve as visões Mês, Semana e Dia: cada
 * espaço (`DropSlot`) recebe posts e cada card reagendável vira `DraggableCard`. Soltar chama
 * `schedule` com atualização otimista no cache do calendário, volta tudo no erro com a mensagem do
 * código e oferece "Desfazer" por 8 s. O sensor de teclado (espaço pega e solta, setas movem, Esc
 * cancela) anuncia cada passo em pt-BR.
 */
export function CalendarDnd({ children }: { children: ReactNode }) {
  const location = useCurrentLocation();
  const locationId = location?.id ?? '';
  const timeZone = location?.timezone ?? DEFAULT_TIMEZONE;
  const can = useCan();
  const enabled = can('POSTS_PUBLISH');
  const queryClient = useQueryClient();
  const [moving, setMoving] = useState<CalendarItem | null>(null);
  const droppedAt = useRef(0);

  const accountsQuery = useQuery({
    queryKey: connectionsKeys.accounts(locationId),
    queryFn: ({ signal }) => connectionsApi.listAccounts(locationId, signal),
    enabled: Boolean(locationId) && enabled && can('SOCIAL_ACCOUNTS_VIEW'),
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, {
      // Enter continua abrindo o post; só o espaço pega o card.
      keyboardCodes: {
        start: [KeyboardCode.Space],
        cancel: [KeyboardCode.Esc],
        end: [KeyboardCode.Space, KeyboardCode.Enter],
      },
      coordinateGetter: slotKeyboardCoordinates,
    }),
  );

  const calendarKey = useMemo(() => ['posts', locationId, 'calendar'] as const, [locationId]);

  const reschedule = useCallback(
    async (item: CalendarItem, at: string, { undo = false }: { undo?: boolean } = {}) => {
      if (new Date(at).getTime() < Date.now()) {
        toast.error('Escolha um horário no futuro.');
        return;
      }
      const previous = item.at;
      await queryClient.cancelQueries({ queryKey: calendarKey });
      const snapshot: CalendarCache = queryClient.getQueriesData<CalendarResponse>({ queryKey: calendarKey });
      queryClient.setQueriesData<CalendarResponse>({ queryKey: calendarKey }, (data) =>
        moveInCache(data, item.id, at, timeZone),
      );
      try {
        await postsApi.schedule(locationId, item.id, { at });
      } catch (error) {
        for (const [key, data] of snapshot) queryClient.setQueryData(key, data);
        toast.error(postErrorMessage(error));
        void queryClient.invalidateQueries({ queryKey: ['posts', locationId] });
        return;
      }
      void queryClient.invalidateQueries({ queryKey: ['posts', locationId] });
      if (undo) {
        toast.success(`Post voltou para ${movedText(at, timeZone)}`);
        return;
      }
      const canUndo = new Date(previous).getTime() > Date.now();
      toast.success(`Post movido para ${movedText(at, timeZone)}`, {
        duration: UNDO_MS,
        ...(canUndo && {
          action: {
            label: 'Desfazer',
            onClick: () => void reschedule({ ...item, at }, previous, { undo: true }),
          },
        }),
      });
    },
    [queryClient, calendarKey, locationId, timeZone],
  );

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    droppedAt.current = Date.now();
    swallowClickAfterDrop();
    const item = dragItem(active.data.current);
    const slot = dropSlot(over?.data.current);
    if (!item || !slot) return;
    const at = dropInstant(item, slot, timeZone).toISOString();
    if (new Date(at).getTime() === new Date(item.at).getTime()) return;
    void reschedule(item, at);
  };

  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      const item = dragItem(active.data.current);
      const time = item ? ` das ${formatTimeIn(item.at, timeZone)}` : '';
      return `Post${time} pego. Use as setas para escolher o dia ou horário e espaço para soltar; Esc cancela.`;
    },
    onDragOver: ({ over }) => {
      const slot = dropSlot(over?.data.current);
      return slot ? `Sobre ${slotLabel(slot)}.` : 'Fora do calendário.';
    },
    onDragEnd: ({ over }) => {
      const slot = dropSlot(over?.data.current);
      return slot
        ? `Post solto em ${slotLabel(slot)}.`
        : 'Post solto fora do calendário. Ele voltou ao lugar.';
    },
    onDragCancel: () => 'Arrastar cancelado. O post voltou ao lugar.',
  };

  const api = useMemo<DndApi>(
    () => ({
      enabled,
      openMove: setMoving,
      suppressClick: () => Date.now() - droppedAt.current < 400,
    }),
    [enabled],
  );

  return (
    <DndApiContext.Provider value={api}>
      <DndContext
        sensors={sensors}
        collisionDetection={slotUnderPoint}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          droppedAt.current = Date.now();
          swallowClickAfterDrop();
        }}
        accessibility={{
          announcements,
          screenReaderInstructions: {
            draggable:
              'Para mover o post, pressione espaço. Use as setas para escolher outro dia ou horário e espaço de novo para soltar. Esc cancela.',
          },
        }}
      >
        {children}
      </DndContext>
      {moving && (
        <MoveDialog
          item={moving}
          locationId={locationId}
          timeZone={timeZone}
          accounts={accountsQuery.data ?? []}
          onOpenChange={(open) => !open && setMoving(null)}
          onConfirm={(at) => {
            const item = moving;
            setMoving(null);
            void reschedule(item, at);
          }}
        />
      )}
    </DndApiContext.Provider>
  );
}

/** Espaço do calendário que recebe posts: a célula do dia (Mês) ou do horário (grade). */
export function DropSlot({
  slot,
  className,
  ...props
}: Omit<ComponentProps<'div'>, 'slot'> & { slot: CalendarSlot }) {
  const { setNodeRef, isOver } = useDroppable({ id: slotId(slot), data: { slot } satisfies DropData });
  return <div ref={setNodeRef} className={cn(className, isOver && 'bg-primary/10')} {...props} />;
}

/**
 * Card do calendário. Para MANAGER e item reagendável (CMP-09.7), arrasta e ganha o botão
 * "Mover para…" (CMP-09.6); os demais são o `PostCard` de sempre.
 */
export function DraggableCard(props: PostCardProps) {
  const { enabled } = useContext(DndApiContext);
  // Post publicado direto na rede (HIS-02.9) nunca é arrastado: é somente leitura.
  if (!enabled || !props.item.reschedulable || isNativePost(props.item)) return <PostCard {...props} />;
  return <ActiveCard {...props} />;
}

function ActiveCard({ item, className, style, tabIndex, ...props }: PostCardProps) {
  const { openMove, suppressClick } = useContext(DndApiContext);
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: item.id,
    data: { item } satisfies DragData,
  });
  const wrapperStyle: CSSProperties = {
    ...style,
    ...(transform && { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)` }),
  };
  return (
    <div
      ref={setNodeRef}
      {...{ [DRAGGING_ATTR]: isDragging ? 'true' : undefined }}
      className={cn(
        'group/drag relative flex min-w-0 flex-col focus-within:z-20',
        className,
        isDragging && 'z-50 opacity-80 shadow-lg',
      )}
      style={wrapperStyle}
    >
      <PostCard
        item={item}
        tabIndex={tabIndex}
        {...props}
        {...listeners}
        aria-describedby={attributes['aria-describedby']}
        className="h-full cursor-grab touch-none active:cursor-grabbing"
        onClickCapture={(event) => {
          if (suppressClick()) event.preventDefault();
        }}
      />
      <button
        type="button"
        {...{ [CELL_ITEM_ATTR]: '' }}
        tabIndex={tabIndex}
        aria-label="Mover para…"
        title="Mover para…"
        onClick={() => openMove(item)}
        className="absolute right-0.5 bottom-0.5 grid size-5 place-items-center rounded bg-card/90 text-muted-foreground opacity-0 outline-none group-hover/drag:opacity-100 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <CalendarClock aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}
