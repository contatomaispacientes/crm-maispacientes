import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import { Check, Film, GripVertical, Images, Loader, Upload, X } from 'lucide-react';
import { checkUpload, type AssetDto } from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { locationApi } from '@/lib/location-api';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { uploadErrorMessage, uploadRejection } from '@/lib/media-errors';
import { putFile } from '@/lib/upload';
import { cn } from '@/lib/utils';

/** Teto de mídias de um post (`CreatePostBody.mediaAssetIds`). */
export const MAX_MEDIA = 10;
const ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4,video/quicktime';

/** Move o item de `from` para `to`, deslocando os do meio. */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}

interface UploadItem {
  key: number;
  name: string;
  progress: number;
  state: 'sending' | 'error';
  message?: string;
}

/**
 * Mídias do post (CMP-04.4): grade de miniaturas que se reordena arrastando ou pelo teclado
 * (`@dnd-kit/core`, ADR-022: espaço pega e solta, setas movem, Esc cancela), "Da biblioteca" e
 * "Enviar arquivo" sem sair da tela. A mídia vale para todos os destinos.
 */
export function MediaField({
  locationId,
  value,
  onChange,
  readOnly,
  canUpload,
  issues,
}: {
  locationId: string;
  value: readonly AssetDto[];
  onChange: (next: AssetDto[]) => void;
  readOnly: boolean;
  canUpload: boolean;
  issues: ReactNode;
}) {
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const counter = useRef(0);
  // Os valores mais recentes, para os envios que terminam depois de outras mudanças.
  const latest = useRef(value);
  latest.current = value;
  const room = MAX_MEDIA - value.length;

  const patchUpload = (key: number, changes: Partial<UploadItem>) =>
    setUploads((current) => current.map((item) => (item.key === key ? { ...item, ...changes } : item)));

  const sendFile = async (file: File) => {
    const key = ++counter.current;
    const check = checkUpload({ mime: file.type, sizeBytes: file.size });
    if (!check.ok) {
      setUploads((current) => [
        ...current,
        {
          key,
          name: file.name,
          progress: 0,
          state: 'error',
          message: uploadRejection(check.code, file.type),
        },
      ]);
      return;
    }
    setUploads((current) => [...current, { key, name: file.name, progress: 0, state: 'sending' }]);
    try {
      const target = await locationApi.requestUpload(locationId, {
        fileName: file.name,
        mime: file.type,
        sizeBytes: file.size,
      });
      await putFile(target.uploadUrl, file, target.requiredHeaders, (fraction) =>
        patchUpload(key, { progress: fraction }),
      );
      const asset = await locationApi.completeUpload(locationId, target.assetId);
      setUploads((current) => current.filter((item) => item.key !== key));
      if (latest.current.length < MAX_MEDIA) onChange([...latest.current, asset]);
    } catch (error) {
      patchUpload(key, { state: 'error', message: uploadErrorMessage(error) });
    }
  };

  return (
    <section aria-labelledby="composer-midia" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="composer-midia" className="font-semibold">
          Mídia{' '}
          <span className="font-normal text-muted-foreground tabular">
            ({value.length} de {MAX_MEDIA})
          </span>
        </h2>
        {!readOnly && (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={room <= 0} onClick={() => setLibraryOpen(true)}>
              <Images aria-hidden />
              Da biblioteca
            </Button>
            {canUpload && (
              <Button variant="outline" size="sm" disabled={room <= 0} onClick={() => input.current?.click()}>
                <Upload aria-hidden />
                Enviar arquivo
              </Button>
            )}
          </div>
        )}
      </div>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={ACCEPT}
        aria-label="Escolher arquivos para o post"
        onChange={(event) => {
          for (const file of Array.from(event.target.files ?? []).slice(0, room)) void sendFile(file);
          event.target.value = '';
        }}
      />

      {value.length === 0 ? (
        <p className="rounded-md border border-dashed px-3 py-4 text-center text-muted-foreground">
          Nenhuma mídia. Posts de texto e link no Facebook não precisam de mídia.
        </p>
      ) : (
        <SortableMedia value={value} onChange={onChange} readOnly={readOnly} />
      )}

      {uploads.length > 0 && (
        <ul aria-label="Envios" className="space-y-1.5">
          {uploads.map((item) => (
            <li key={item.key} className="flex items-center gap-3 rounded-md border px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate">{item.name}</p>
                {item.state === 'sending' ? (
                  <div
                    role="progressbar"
                    aria-label={`Enviando ${item.name}`}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(item.progress * 100)}
                    className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary"
                  >
                    <div
                      className="h-full bg-primary"
                      style={{ width: `${Math.round(item.progress * 100)}%` }}
                    />
                  </div>
                ) : (
                  <p role="alert" className="text-destructive">
                    {item.message}
                  </p>
                )}
              </div>
              {item.state === 'error' && (
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Dispensar aviso de ${item.name}`}
                  onClick={() => setUploads((current) => current.filter((u) => u.key !== item.key))}
                >
                  <X aria-hidden />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {issues}

      {libraryOpen && (
        <LibraryDialog
          locationId={locationId}
          chosen={value}
          room={room}
          onClose={() => setLibraryOpen(false)}
          onAdd={(assets) => {
            onChange([...value, ...assets]);
            setLibraryOpen(false);
          }}
        />
      )}
    </section>
  );
}

const nameOf = (value: readonly AssetDto[], id: UniqueIdentifier) =>
  value.find((item) => item.id === id)?.fileName ?? 'mídia';
const positionOf = (value: readonly AssetDto[], id: UniqueIdentifier | undefined) =>
  value.findIndex((item) => item.id === id) + 1;

function SortableMedia({
  value,
  onChange,
  readOnly,
}: {
  value: readonly AssetDto[];
  onChange: (next: AssetDto[]) => void;
  readOnly: boolean;
}) {
  // Pelo teclado, o destino é a posição vizinha (setas), não a geometria: as miniaturas quebram
  // linha e o destino precisa ser previsível para quem não vê a tela.
  const keyboardTarget = useRef<number | null>(null);
  const ids = useRef<string[]>([]);
  ids.current = value.map((item) => item.id);

  const coordinateGetter: KeyboardCoordinateGetter = useCallback((event, { currentCoordinates }) => {
    const step =
      event.code === 'ArrowRight' || event.code === 'ArrowDown'
        ? 1
        : event.code === 'ArrowLeft' || event.code === 'ArrowUp'
          ? -1
          : 0;
    if (step === 0 || keyboardTarget.current === null) return undefined;
    keyboardTarget.current = Math.min(ids.current.length - 1, Math.max(0, keyboardTarget.current + step));
    // Um passo pequeno só para o dnd-kit recalcular o alvo.
    return { x: currentCoordinates.x + step, y: currentCoordinates.y };
  }, []);

  const collisionDetection: CollisionDetection = useCallback((args) => {
    const index = keyboardTarget.current;
    const id = index === null ? undefined : ids.current[index];
    return id ? [{ id }] : closestCenter(args);
  }, []);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter }),
  );

  const announcements: Announcements = {
    onDragStart: ({ active }) =>
      `Mídia ${nameOf(value, active.id)} pega na posição ${positionOf(value, active.id)} de ${value.length}. Use as setas para mover.`,
    onDragOver: ({ active, over }) =>
      over
        ? `Mídia ${nameOf(value, active.id)} sobre a posição ${positionOf(value, over.id)} de ${value.length}.`
        : `Mídia ${nameOf(value, active.id)} fora da grade.`,
    onDragEnd: ({ active, over }) =>
      over
        ? `Mídia ${nameOf(value, active.id)} solta na posição ${positionOf(value, over.id)} de ${value.length}.`
        : `Mídia ${nameOf(value, active.id)} solta sem mudar de lugar.`,
    onDragCancel: ({ active }) => `Movimento cancelado. A mídia ${nameOf(value, active.id)} voltou ao lugar.`,
  };

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    keyboardTarget.current =
      activatorEvent instanceof KeyboardEvent ? ids.current.indexOf(String(active.id)) : null;
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    keyboardTarget.current = null;
    if (!over || over.id === active.id) return;
    const from = ids.current.indexOf(String(active.id));
    const to = ids.current.indexOf(String(over.id));
    if (from >= 0 && to >= 0) onChange(moveItem(value, from, to));
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => (keyboardTarget.current = null)}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            'Para reordenar, aperte espaço para pegar a mídia, use as setas para mudar a posição e espaço de novo para soltar. Esc cancela.',
        },
      }}
    >
      <ol
        aria-label="Mídias do post, na ordem"
        className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-5"
      >
        {value.map((item, index) => (
          <MediaTile
            key={item.id}
            item={item}
            index={index}
            total={value.length}
            readOnly={readOnly}
            onRemove={() => onChange(value.filter((other) => other.id !== item.id))}
          />
        ))}
      </ol>
    </DndContext>
  );
}

function Thumb({ item }: { item: AssetDto }) {
  return item.kind === 'IMAGE' ? (
    <img src={item.publicUrl} alt="" loading="lazy" className="size-full object-cover" />
  ) : (
    <span className="relative grid size-full place-items-center bg-secondary text-muted-foreground">
      <Film aria-hidden className="size-6" />
    </span>
  );
}

function MediaTile({
  item,
  index,
  total,
  readOnly,
  onRemove,
}: {
  item: AssetDto;
  index: number;
  total: number;
  readOnly: boolean;
  onRemove: () => void;
}) {
  const drag = useDraggable({
    id: item.id,
    disabled: readOnly,
    attributes: { roleDescription: 'mídia reordenável' },
  });
  const drop = useDroppable({ id: item.id });
  const setRef = (node: HTMLElement | null) => {
    drag.setNodeRef(node);
    drop.setNodeRef(node);
  };
  const style = drag.transform
    ? { transform: `translate3d(${drag.transform.x}px, ${drag.transform.y}px, 0)` }
    : undefined;
  const label = `${index + 1} de ${total}: ${item.fileName}`;

  return (
    <li
      ref={setRef}
      style={style}
      data-media-index={index}
      className={cn(
        'relative overflow-hidden rounded-md border bg-background',
        drag.isDragging && 'z-10 shadow-lg',
        drop.isOver && !drag.isDragging && 'ring-2 ring-ring',
      )}
    >
      <div className="aspect-square">
        <Thumb item={item} />
      </div>
      <p className="truncate px-2 py-1 text-xs" title={item.fileName}>
        <span className="tabular">{index + 1}.</span> {item.fileName}
      </p>
      {!readOnly && (
        <div className="absolute top-1 right-1 left-1 flex justify-between">
          <button
            type="button"
            ref={drag.setActivatorNodeRef}
            {...drag.attributes}
            {...drag.listeners}
            aria-label={`Mover mídia ${label}`}
            className="grid size-7 cursor-grab touch-none place-items-center rounded-md bg-card/90 text-foreground shadow-sm focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none active:cursor-grabbing"
          >
            <GripVertical aria-hidden className="size-4" />
          </button>
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remover mídia ${label}`}
            className="grid size-7 place-items-center rounded-md bg-card/90 text-foreground shadow-sm focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      )}
    </li>
  );
}

/** Biblioteca da sub-conta (spec 00): escolhe mídias prontas, até o teto do post. */
function LibraryDialog({
  locationId,
  chosen,
  room,
  onClose,
  onAdd,
}: {
  locationId: string;
  chosen: readonly AssetDto[];
  room: number;
  onClose: () => void;
  onAdd: (assets: AssetDto[]) => void;
}) {
  const [picked, setPicked] = useState<AssetDto[]>([]);
  const query = useQuery({
    queryKey: ['assets', locationId, { page: 1, pageSize: 48, composer: true }],
    queryFn: ({ signal }) => locationApi.listAssets(locationId, { page: 1, pageSize: 48 }, signal),
  });
  const items = (query.data?.items ?? []).filter(
    (asset) =>
      asset.status === 'READY' && asset.kind !== 'DOCUMENT' && !chosen.some((c) => c.id === asset.id),
  );
  const toggle = (asset: AssetDto) =>
    setPicked((current) =>
      current.some((item) => item.id === asset.id)
        ? current.filter((item) => item.id !== asset.id)
        : current.length < room
          ? [...current, asset]
          : current,
    );

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[min(44rem,calc(100vw-2rem))]">
        <DialogHeader
          title="Escolher da biblioteca"
          description={`Imagens e vídeos desta sub-conta. Você pode escolher mais ${room}.`}
        />
        {query.isPending && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader aria-hidden className="size-4 animate-spin" />
            Carregando a biblioteca…
          </p>
        )}
        <FormError>{query.isError && agencyErrorMessage(query.error)}</FormError>
        {query.isSuccess && items.length === 0 && (
          <p className="text-muted-foreground">Nenhuma mídia disponível. Envie um arquivo pelo composer.</p>
        )}
        {items.length > 0 && (
          <ul
            aria-label="Biblioteca"
            className="grid max-h-[50vh] grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4"
          >
            {items.map((asset) => {
              const on = picked.some((item) => item.id === asset.id);
              return (
                <li key={asset.id}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(asset)}
                    className={cn(
                      'relative block w-full overflow-hidden rounded-md border text-left focus-visible:ring-[3px] focus-visible:ring-ring/40 focus-visible:outline-none',
                      on && 'ring-2 ring-primary',
                    )}
                  >
                    <span className="block aspect-square">
                      <Thumb item={asset} />
                    </span>
                    <span className="block truncate px-1.5 py-1 text-xs">{asset.fileName}</span>
                    {on && (
                      <span className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-primary text-primary-foreground">
                        <Check aria-hidden className="size-3" />
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={picked.length === 0} onClick={() => onAdd(picked)}>
            Adicionar {picked.length > 0 ? `(${picked.length})` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
