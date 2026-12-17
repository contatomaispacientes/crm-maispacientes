import { useId, useRef, useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileUp, History, Loader, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_TIMEZONE,
  IMPORT_COLUMN_LABELS,
  localDate,
  splitImportTags,
  type ImportColumn,
  type ImportMode,
  type ImportPreviewRow,
  type ImportRowData,
  type ImportSummary,
} from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { EmptyState, QueryStates } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { useCurrentLocation } from '@/features/location/location-context';
import { postErrorMessage } from '@/features/posts/post-errors';
import { postsKeys } from '@/features/posts/posts-api';
import { FORMAT_LABEL } from '@/features/posts/previews/parts';
import { formatDateTime } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { downloadImportTemplate, readImportFile } from './import-file';
import { importsApi, importsKeys } from './imports-api';

const CAPTION_PREVIEW = 60;

const MODE_LABEL: Record<ImportMode, string> = {
  DRAFTS: 'Rascunhos',
  SCHEDULE_READY: 'Agendar os prontos',
};

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const postsText = (count: number) => plural(count, 'post', 'posts');

interface Review {
  fileName: string;
  rows: ImportRowData[];
  preview: ImportPreviewRow[];
}

/** Importação de posts por CSV (spec 06, LOP-04). */
export function ImportPage() {
  const location = useCurrentLocation();
  const locationId = location?.id ?? '';
  const timeZone = location?.timezone ?? DEFAULT_TIMEZONE;
  const can = useCan();
  const canSchedule = can('POSTS_PUBLISH');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [mode, setMode] = useState<ImportMode>('DRAFTS');

  const preview = useMutation({
    mutationFn: async ({ fileName, rows }: { fileName: string; rows: ImportRowData[] }) => {
      const result = await importsApi.preview(locationId, rows);
      return { fileName, rows, preview: result.rows } satisfies Review;
    },
    onSuccess: setReview,
  });

  const validLines = new Set(review?.preview.filter((row) => row.ok).map((row) => row.line));
  const validRows = review?.rows.filter((row) => validLines.has(row.line)) ?? [];
  const invalidCount = (review?.preview.length ?? 0) - validRows.length;

  const commit = useMutation({
    mutationFn: () =>
      importsApi.commit(locationId, {
        fileName: review!.fileName,
        mode: canSchedule ? mode : 'DRAFTS',
        rows: validRows,
      }),
    onSuccess: (result) => {
      const firstAt = review?.preview
        .filter((row) => row.ok && row.at)
        .map((row) => row.at!)
        .sort()[0];
      const parts = [`${plural(result.created, 'post importado', 'posts importados')}.`];
      if (result.scheduled > 0) parts.push(`${result.scheduled} agendados, ${result.drafts} como rascunho.`);
      toast.success(parts.join(' '), {
        ...(firstAt && {
          action: {
            label: 'Ver no calendário',
            onClick: () =>
              void navigate(
                `/l/${locationId}/calendario?visao=mes&data=${localDate(new Date(firstAt), timeZone)}`,
              ),
          },
        }),
      });
      reset();
      void queryClient.invalidateQueries({ queryKey: importsKeys.list(locationId) });
      void queryClient.invalidateQueries({ queryKey: postsKeys.all(locationId) });
    },
    onError: (error) => toast.error(postErrorMessage(error)),
  });

  function reset() {
    setReview(null);
    setFileError(null);
    setMode('DRAFTS');
    preview.reset();
    if (input.current) input.current.value = '';
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setReview(null);
    setFileError(null);
    preview.reset();
    if (!file) return;
    const result = await readImportFile(file);
    if (!result.ok) {
      setFileError(result.message);
      return;
    }
    preview.mutate({ fileName: file.name, rows: result.rows });
  }

  return (
    <>
      <PageHeader
        title="Importar CSV"
        description="Crie vários posts de uma vez a partir de uma planilha. A mídia é anexada depois, no composer."
        actions={
          <Button variant="outline" onClick={downloadImportTemplate}>
            <Download aria-hidden />
            Baixar modelo
          </Button>
        }
      />

      <section aria-labelledby={`${inputId}-title`} className="space-y-4 rounded-lg border bg-card p-4">
        <div>
          <h2 id={`${inputId}-title`} className="text-base font-semibold">
            Arquivo
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Colunas: {Object.values(IMPORT_COLUMN_LABELS).join(', ')}. Até 1 MB e 500 linhas, separado por “;”
            ou “,”. Várias contas na mesma célula vão separadas por “|”.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label htmlFor={inputId} className="font-medium">
            Arquivo CSV
          </label>
          <input
            ref={input}
            id={inputId}
            type="file"
            accept=".csv,text/csv"
            className="text-sm file:mr-3 file:rounded-md file:border file:border-input/50 file:bg-secondary file:px-3 file:py-1.5 file:text-sm file:font-medium"
            onChange={(event) => void onFile(event)}
          />
          {preview.isPending && (
            <span role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader aria-hidden className="size-4 animate-spin" />
              Conferindo as linhas…
            </span>
          )}
        </div>
        <FormError>{fileError ?? (preview.isError && postErrorMessage(preview.error))}</FormError>
      </section>

      {review && (
        <section aria-label="Revisão da importação" className="mt-6 space-y-4 rounded-lg border bg-card p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{review.fileName}</h2>
            <p role="status" className="text-sm text-muted-foreground">
              {plural(validRows.length, 'válida', 'válidas')}, {invalidCount} com erro
            </p>
          </div>
          <ReviewTable rows={review.rows} preview={review.preview} />

          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 font-medium">Como importar</legend>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="radio"
                name={`${inputId}-mode`}
                value="DRAFTS"
                className="size-4 accent-primary"
                checked={mode === 'DRAFTS'}
                onChange={() => setMode('DRAFTS')}
              />
              Rascunhos, com dia e hora planejados
            </label>
            {canSchedule && (
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name={`${inputId}-mode`}
                  value="SCHEDULE_READY"
                  className="size-4 accent-primary"
                  checked={mode === 'SCHEDULE_READY'}
                  onChange={() => setMode('SCHEDULE_READY')}
                />
                Agendar os prontos (os que não passam nas regras das redes ficam como rascunho)
              </label>
            )}
          </fieldset>

          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={validRows.length === 0 || commit.isPending} onClick={() => commit.mutate()}>
              {commit.isPending ? <Loader aria-hidden className="animate-spin" /> : <FileUp aria-hidden />}
              Importar {postsText(validRows.length)}
            </Button>
            <Button variant="outline" onClick={reset}>
              Cancelar
            </Button>
            {invalidCount > 0 && (
              <p className="text-sm text-muted-foreground">
                As linhas com erro ficam de fora. Corrija a planilha e envie de novo.
              </p>
            )}
          </div>
        </section>
      )}

      <RecentImports locationId={locationId} canUndo={can('POSTS_EDIT')} />
    </>
  );
}

function ReviewTable({ rows, preview }: { rows: ImportRowData[]; preview: ImportPreviewRow[] }) {
  const byLine = new Map(rows.map((row) => [row.line, row]));
  return (
    <Table>
      <caption className="sr-only">Linhas do arquivo e o resultado da validação</caption>
      <THead>
        <tr>
          <Th>Linha</Th>
          <Th>Data e hora</Th>
          <Th>Contas</Th>
          <Th>Legenda</Th>
          <Th>Formato</Th>
          <Th>Categoria</Th>
          <Th>Tags</Th>
          <Th>Situação</Th>
        </tr>
      </THead>
      <TBody>
        {preview.map((result) => {
          const row = byLine.get(result.line);
          const fields = new Set<ImportColumn>(result.errors.map((error) => error.field));
          const bad = (...columns: ImportColumn[]) =>
            columns.some((column) => fields.has(column)) && 'text-destructive';
          const caption = row?.caption ?? '';
          return (
            <tr key={result.line}>
              <Td className="tabular">{result.line}</Td>
              <Td className={cn('whitespace-nowrap', bad('date', 'time'))}>
                {row ? `${row.date} ${row.time}`.trim() : ''}
              </Td>
              <Td className={cn(bad('accounts'))}>{row?.accounts}</Td>
              <Td className={cn('max-w-xs truncate', bad('caption', 'firstComment'))} title={caption}>
                {caption.length > CAPTION_PREVIEW ? `${caption.slice(0, CAPTION_PREVIEW)}…` : caption}
              </Td>
              <Td className={cn(bad('format'))}>
                {result.format ? FORMAT_LABEL[result.format] : row?.format || 'Padrão da rede'}
              </Td>
              <Td className={cn('max-w-40 truncate', bad('category'))} title={row?.category || undefined}>
                {row?.category || <span className="text-muted-foreground">Sem categoria</span>}
              </Td>
              <Td className={cn('max-w-48', bad('tags'))}>
                {row && splitImportTags(row.tags).length > 0 ? (
                  splitImportTags(row.tags).join(', ')
                ) : (
                  <span className="text-muted-foreground">Sem tags</span>
                )}
              </Td>
              <Td>
                {result.ok ? (
                  <Badge tone="success">Válida</Badge>
                ) : (
                  <ul className="space-y-0.5 text-destructive">
                    {result.errors.map((error, index) => (
                      <li key={index}>
                        <span className="font-medium">{IMPORT_COLUMN_LABELS[error.field]}:</span>{' '}
                        {error.message}
                      </li>
                    ))}
                  </ul>
                )}
              </Td>
            </tr>
          );
        })}
      </TBody>
    </Table>
  );
}

function RecentImports({ locationId, canUndo }: { locationId: string; canUndo: boolean }) {
  const [undoing, setUndoing] = useState<ImportSummary | null>(null);
  const query = useQuery({
    queryKey: importsKeys.list(locationId),
    queryFn: ({ signal }) => importsApi.list(locationId, signal),
    enabled: Boolean(locationId),
  });
  return (
    <section aria-labelledby="recent-imports-title" className="mt-6 rounded-lg border bg-card p-4">
      <h2 id="recent-imports-title" className="mb-3 text-base font-semibold">
        Importações recentes
      </h2>
      <QueryStates
        query={query}
        loadingRows={3}
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<History aria-hidden className="size-6" />}
            title="Nenhuma importação ainda"
            description="As 20 importações mais recentes aparecem aqui."
            headingLevel="h2"
          />
        }
      >
        {(data) => (
          <Table>
            <THead>
              <tr>
                <Th>Arquivo</Th>
                <Th>Quando</Th>
                <Th>Quem</Th>
                <Th>Modo</Th>
                <Th>Linhas</Th>
                <Th>Criados</Th>
                <Th>Agendados</Th>
                <Th>
                  <span className="sr-only">Ações</span>
                </Th>
              </tr>
            </THead>
            <TBody>
              {data.items.map((item) => (
                <tr key={item.id}>
                  <Td className="max-w-xs truncate font-medium" title={item.fileName}>
                    {item.fileName}
                  </Td>
                  <Td className="whitespace-nowrap">{formatDateTime(item.createdAt)}</Td>
                  <Td>{item.createdBy.name}</Td>
                  <Td>{MODE_LABEL[item.mode]}</Td>
                  <Td className="tabular">{item.rowCount}</Td>
                  <Td className="tabular">{item.createdCount}</Td>
                  <Td className="tabular">{item.scheduledCount}</Td>
                  <Td className="text-right">
                    {item.undoneAt ? (
                      <Badge>Desfeita</Badge>
                    ) : (
                      canUndo && (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Desfazer a importação ${item.fileName}`}
                          onClick={() => setUndoing(item)}
                        >
                          <Undo2 aria-hidden />
                          Desfazer
                        </Button>
                      )
                    )}
                  </Td>
                </tr>
              ))}
            </TBody>
          </Table>
        )}
      </QueryStates>
      {undoing && <UndoDialog locationId={locationId} item={undoing} onClose={() => setUndoing(null)} />}
    </section>
  );
}

function UndoDialog({
  locationId,
  item,
  onClose,
}: {
  locationId: string;
  item: ImportSummary;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const undo = useMutation({
    mutationFn: () => importsApi.undo(locationId, item.id),
    onSuccess: ({ removed, kept }) => {
      const parts = [`${plural(removed, 'post apagado', 'posts apagados')}.`];
      if (kept > 0) parts.push(`${plural(kept, 'post ficou', 'posts ficaram')} por já ter saído.`);
      toast.success(parts.join(' '));
      void queryClient.invalidateQueries({ queryKey: importsKeys.list(locationId) });
      void queryClient.invalidateQueries({ queryKey: postsKeys.all(locationId) });
      onClose();
    },
  });
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent
        title={`Desfazer a importação ${item.fileName}?`}
        description="Os posts desta importação que ainda não foram publicados são apagados. Os que já saíram ficam."
      >
        <FormError>{undo.isError && postErrorMessage(undo.error)}</FormError>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Voltar
            </Button>
          </AlertDialogCancel>
          <Button variant="destructive" size="lg" disabled={undo.isPending} onClick={() => undo.mutate()}>
            {undo.isPending && <Loader aria-hidden className="animate-spin" />}
            Desfazer importação
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
