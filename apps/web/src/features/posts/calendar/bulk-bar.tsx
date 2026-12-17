import { useId } from 'react';
import { Ban, CheckSquare, Clock, Loader, Square, Tag, Tags, Trash2, X } from 'lucide-react';
import { BULK_MAX_POSTS } from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import { bulkTooLargeMessage, postsCount } from './bulk-dialog';

/**
 * Barra das ações em massa da Lista (CMP-10.1–10.5): quantos estão
 * selecionados, "Selecionar página", "Selecionar todos os N" e as ações. Fica bloqueada com
 * progresso indeterminado enquanto a ação roda. Sem `onShift`/`onCancel`/`onDelete` (EDITOR,
 * CAT-06.1), só "Definir categoria" e "Adicionar tags".
 */
export function BulkBar({
  count,
  total,
  pageSelected,
  busy,
  loadingAll,
  onTogglePage,
  onSelectAll,
  onClear,
  onShift,
  onCancel,
  onDelete,
  onSetCategory,
  onAddTags,
}: {
  /** Posts selecionados (em qualquer página). */
  count: number;
  /** Posts que atendem aos filtros. */
  total: number;
  /** Todos os posts da página atual estão selecionados. */
  pageSelected: boolean;
  busy: boolean;
  loadingAll: boolean;
  onTogglePage: () => void;
  onSelectAll: () => void;
  onClear: () => void;
  onShift?: () => void;
  onCancel?: () => void;
  onDelete?: () => void;
  /** "Definir categoria" e "Adicionar tags" (CAT-03.5). */
  onSetCategory: () => void;
  onAddTags: () => void;
}) {
  const id = useId();
  const allTooMany = total > BULK_MAX_POSTS;
  const selectionTooMany = count > BULK_MAX_POSTS;
  const allSelected = total > 0 && count >= total;
  const actionsDisabled = busy || count === 0 || selectionTooMany;

  return (
    <section
      aria-label="Seleção e ações em massa"
      aria-busy={busy || undefined}
      className="space-y-2 border-b bg-secondary/40 px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p aria-live="polite" className="min-w-36 font-medium tabular">
          {count === 0
            ? 'Nenhum post selecionado'
            : `${postsCount(count)} ${count === 1 ? 'selecionado' : 'selecionados'}`}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={onTogglePage}>
            {pageSelected ? <Square aria-hidden /> : <CheckSquare aria-hidden />}
            {pageSelected ? 'Desmarcar página' : 'Selecionar página'}
          </Button>
          {!allSelected && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy || loadingAll || allTooMany}
              aria-describedby={allTooMany ? `${id}-limit` : undefined}
              onClick={onSelectAll}
            >
              {loadingAll && <Loader aria-hidden className="animate-spin" />}
              Selecionar todos os {total}
            </Button>
          )}
          {count > 0 && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={onClear}>
              <X aria-hidden />
              Limpar seleção
            </Button>
          )}
        </div>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {onShift && (
            <Button variant="outline" size="sm" disabled={actionsDisabled} onClick={onShift}>
              <Clock aria-hidden />
              Adiar
            </Button>
          )}
          {onCancel && (
            <Button variant="outline" size="sm" disabled={actionsDisabled} onClick={onCancel}>
              <Ban aria-hidden />
              Cancelar
            </Button>
          )}
          <Button variant="outline" size="sm" disabled={actionsDisabled} onClick={onSetCategory}>
            <Tags aria-hidden />
            Definir categoria
          </Button>
          <Button variant="outline" size="sm" disabled={actionsDisabled} onClick={onAddTags}>
            <Tag aria-hidden />
            Adicionar tags
          </Button>
          {onDelete && (
            <Button variant="outline" size="sm" disabled={actionsDisabled} onClick={onDelete}>
              <Trash2 aria-hidden />
              Apagar
            </Button>
          )}
        </div>
      </div>
      {(allTooMany || selectionTooMany) && (
        <p id={`${id}-limit`} className="text-muted-foreground">
          {bulkTooLargeMessage()}
        </p>
      )}
      {busy && (
        <div className="flex items-center gap-3">
          {/* Sem `value`: progresso indeterminado (o servidor responde só no fim). */}
          <progress aria-label="Aplicando a ação em massa" className="h-1.5 w-40 accent-primary" />
          <span className="text-muted-foreground">Aplicando a {postsCount(count)}…</span>
        </div>
      )}
    </section>
  );
}
