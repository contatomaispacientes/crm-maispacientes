import { useCallback, useRef, useState, type DragEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Film, Images, Loader, Trash2, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import { checkUpload, type AssetDto, type AssetKind, type AssetSort } from '@crmsociais/shared';
import { FormError, Notice } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { Pagination } from '@/components/pagination';
import { SearchBox } from '@/components/search-box';
import { EmptyState, QueryStates } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { useCurrentLocation } from '@/features/location/location-context';
import { agencyErrorMessage } from '@/lib/agency-errors';
import { formatDateTime } from '@/lib/format';
import { pick, useListParams } from '@/lib/list-params';
import { locationApi } from '@/lib/location-api';
import { ASSET_KIND_LABEL, uploadErrorMessage, uploadRejection } from '@/lib/media-errors';
import { useCan } from '@/lib/permissions';
import { putFile } from '@/lib/upload';

const PAGE_SIZE = 24;
const KINDS = ['todos', 'imagem', 'video', 'pdf'] as const;
const KIND_PARAM: Record<(typeof KINDS)[number], AssetKind | undefined> = {
  todos: undefined,
  imagem: 'IMAGE',
  video: 'VIDEO',
  pdf: 'DOCUMENT',
};
const SORTS = ['recentes', 'antigos', 'nome', 'tamanho'] as const;
const SORT_PARAM: Record<(typeof SORTS)[number], AssetSort> = {
  recentes: 'created_desc',
  antigos: 'created_asc',
  nome: 'name_asc',
  tamanho: 'size_desc',
};
const ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4,video/quicktime,application/pdf';

interface UploadItem {
  key: number;
  name: string;
  progress: number;
  state: 'sending' | 'done' | 'error';
  message?: string;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Biblioteca de mídia da sub-conta (FND-09.4, FND-11.7). */
export function MediaPage() {
  const location = useCurrentLocation();
  const can = useCan();
  const queryClient = useQueryClient();
  const { params, update, page } = useListParams();
  const search = params.get('busca') ?? '';
  const kind = pick(params.get('tipo'), KINDS, 'todos');
  const sort = pick(params.get('ordem'), SORTS, 'recentes');
  const [uploads, setUploads] = useState<UploadItem[]>([]);
  const [deleting, setDeleting] = useState<AssetDto | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const counter = useRef(0);

  const locationId = location?.id ?? '';
  const archived = location?.status === 'ARCHIVED';
  const canUpload = can('MEDIA_UPLOAD') && !archived;
  const canDelete = can('MEDIA_DELETE') && !archived;

  const query = useQuery({
    queryKey: ['assets', locationId, { page, search, kind, sort }],
    queryFn: ({ signal }) =>
      locationApi.listAssets(
        locationId,
        { page, pageSize: PAGE_SIZE, search, kind: KIND_PARAM[kind], sort: SORT_PARAM[sort] },
        signal,
      ),
    enabled: Boolean(locationId),
    placeholderData: (previous) => previous,
  });

  const patchUpload = useCallback((key: number, changes: Partial<UploadItem>) => {
    setUploads((current) => current.map((item) => (item.key === key ? { ...item, ...changes } : item)));
  }, []);

  const sendFile = useCallback(
    async (file: File) => {
      const key = ++counter.current;
      const check = checkUpload({ mime: file.type, sizeBytes: file.size });
      if (!check.ok) {
        // Barrado no cliente: nem chega a pedir a URL (FND-09.2).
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
        await locationApi.completeUpload(locationId, target.assetId);
        patchUpload(key, { progress: 1, state: 'done' });
        await queryClient.invalidateQueries({ queryKey: ['assets', locationId] });
      } catch (error) {
        patchUpload(key, { state: 'error', message: uploadErrorMessage(error) });
      }
    },
    [locationId, patchUpload, queryClient],
  );

  const sendFiles = (files: FileList | File[]) => {
    if (!canUpload) return;
    for (const file of Array.from(files)) void sendFile(file);
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    sendFiles(event.dataTransfer.files);
  };

  const filtered = Boolean(search) || kind !== 'todos';

  return (
    <>
      <PageHeader
        title="Mídia"
        description="Imagens, vídeos e PDFs desta sub-conta, prontos para usar nos posts."
        actions={
          canUpload && (
            <Button onClick={() => input.current?.click()}>
              <Upload aria-hidden />
              Enviar arquivos
            </Button>
          )
        }
      />
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept={ACCEPT}
        aria-label="Escolher arquivos"
        onChange={(event) => {
          sendFiles(event.target.files ?? []);
          event.target.value = '';
        }}
      />

      {archived && (
        <div className="mb-4">
          <Notice>Esta sub-conta está arquivada: a mídia fica só para consulta.</Notice>
        </div>
      )}

      <div
        className={`rounded-lg border bg-card ${dragging ? 'ring-2 ring-ring' : ''}`}
        onDragOver={(event) => {
          if (!canUpload) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={canUpload ? onDrop : undefined}
      >
        <div className="flex flex-wrap items-center gap-3 border-b p-3">
          <SearchBox label="Buscar mídia" value={search} onChange={(value) => update({ busca: value })} />
          <div className="w-full sm:w-40">
            <Select
              aria-label="Tipo"
              value={kind}
              onChange={(event) => update({ tipo: event.target.value }, { tipo: 'todos' })}
            >
              <option value="todos">Todos os tipos</option>
              <option value="imagem">Imagens</option>
              <option value="video">Vídeos</option>
              <option value="pdf">PDFs</option>
            </Select>
          </div>
          <div className="w-full sm:w-44">
            <Select
              aria-label="Ordenar por"
              value={sort}
              onChange={(event) => update({ ordem: event.target.value }, { ordem: 'recentes' })}
            >
              <option value="recentes">Mais recentes</option>
              <option value="antigos">Mais antigos</option>
              <option value="nome">Nome (A–Z)</option>
              <option value="tamanho">Maiores primeiro</option>
            </Select>
          </div>
        </div>

        {uploads.length > 0 && (
          <ul className="divide-y border-b" aria-label="Envios">
            {uploads.map((item) => (
              <UploadRow
                key={item.key}
                item={item}
                onDismiss={() => setUploads((current) => current.filter((u) => u.key !== item.key))}
              />
            ))}
          </ul>
        )}

        <QueryStates
          query={query}
          isEmpty={(data) => data.items.length === 0}
          empty={
            <EmptyState
              icon={<Images aria-hidden className="size-6" />}
              title={filtered ? 'Nenhuma mídia encontrada' : 'Nenhuma mídia ainda'}
              description={
                filtered
                  ? 'Tente outra busca ou outro tipo.'
                  : canUpload
                    ? 'Envie imagens, vídeos ou PDFs. Você também pode arrastar os arquivos para cá.'
                    : 'Quando alguém enviar arquivos, eles aparecem aqui.'
              }
              action={
                canUpload && !filtered ? (
                  <Button onClick={() => input.current?.click()}>
                    <Upload aria-hidden />
                    Enviar arquivos
                  </Button>
                ) : undefined
              }
            />
          }
        >
          {(data) => (
            <>
              <ul className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                {data.items.map((asset) => (
                  <AssetCard
                    key={asset.id}
                    asset={asset}
                    onDelete={canDelete ? () => setDeleting(asset) : undefined}
                  />
                ))}
              </ul>
              <Pagination
                page={data.page}
                pageSize={data.pageSize}
                total={data.total}
                onChange={(next) => update({ pagina: String(next) })}
              />
            </>
          )}
        </QueryStates>
      </div>

      {deleting && (
        <DeleteDialog locationId={locationId} asset={deleting} onClose={() => setDeleting(null)} />
      )}
    </>
  );
}

function UploadRow({ item, onDismiss }: { item: UploadItem; onDismiss: () => void }) {
  const percent = Math.round(item.progress * 100);
  return (
    <li className="flex items-center gap-3 px-3 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{item.name}</p>
        {item.state === 'sending' && (
          <div
            role="progressbar"
            aria-label={`Enviando ${item.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
            className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-secondary"
          >
            <div className="h-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
          </div>
        )}
        {item.state === 'done' && <p className="text-success">Enviado</p>}
        {item.state === 'error' && (
          <p role="alert" className="text-destructive">
            {item.message}
          </p>
        )}
      </div>
      {item.state === 'sending' ? (
        <span className="text-xs text-muted-foreground tabular">{percent}%</span>
      ) : (
        <Button variant="ghost" size="icon" onClick={onDismiss}>
          <X aria-hidden />
          <span className="sr-only">Dispensar aviso de {item.name}</span>
        </Button>
      )}
    </li>
  );
}

function AssetCard({ asset, onDelete }: { asset: AssetDto; onDelete?: () => void }) {
  return (
    <li className="group relative overflow-hidden rounded-md border bg-background">
      <div className="grid aspect-square place-items-center bg-secondary text-muted-foreground">
        {asset.kind === 'IMAGE' ? (
          <img src={asset.publicUrl} alt={asset.fileName} loading="lazy" className="size-full object-cover" />
        ) : asset.kind === 'VIDEO' ? (
          <Film aria-hidden className="size-8" />
        ) : (
          <FileText aria-hidden className="size-8" />
        )}
      </div>
      <div className="p-2">
        <p className="truncate font-medium" title={asset.fileName}>
          {asset.fileName}
        </p>
        <p className="text-xs text-muted-foreground">
          {ASSET_KIND_LABEL[asset.kind]} · {formatSize(asset.sizeBytes)} · {formatDateTime(asset.createdAt)}
        </p>
      </div>
      {onDelete && (
        <Button
          variant="secondary"
          size="icon"
          className="absolute top-1.5 right-1.5 opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
          onClick={onDelete}
        >
          <Trash2 aria-hidden />
          <span className="sr-only">Excluir {asset.fileName}</span>
        </Button>
      )}
    </li>
  );
}

function DeleteDialog({
  locationId,
  asset,
  onClose,
}: {
  locationId: string;
  asset: AssetDto;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => locationApi.deleteAsset(locationId, asset.id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['assets', locationId] });
      toast.success('Arquivo excluído.');
      onClose();
    },
  });
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title={`Excluir ${asset.fileName}?`}
        description="O arquivo é apagado da biblioteca e do armazenamento. Isso não pode ser desfeito."
      >
        <FormError>{remove.isError && agencyErrorMessage(remove.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Cancelar
            </Button>
          </AlertDialogCancel>
          <Button variant="destructive" size="lg" disabled={remove.isPending} onClick={() => remove.mutate()}>
            {remove.isPending && <Loader aria-hidden className="animate-spin" />}
            Excluir
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
