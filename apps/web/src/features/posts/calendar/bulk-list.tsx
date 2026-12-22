import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { BULK_MAX_POSTS, type BulkBodyInput, type BulkResult, type PostSummary } from '@crmsociais/shared';
import { isNativePost } from '@/features/history/native-post';
import { AddTagsDialog, SetCategoryDialog } from '@/features/labels/bulk-labels-dialogs';
import { labelsKeys } from '@/features/labels/labels-api';
import { postsApi, postsKeys, type PostsFilters } from '../posts-api';
import { BulkBar } from './bulk-bar';
import {
  BulkResultDialog,
  ConfirmBulkDialog,
  ShiftDialog,
  bulkErrorMessage,
  bulkTooLargeMessage,
  type BulkConfirmAction,
} from './bulk-dialog';
import { ListView } from './list-view';
import { useSelection } from './use-selection';

type Dialog =
  | { kind: 'SHIFT' }
  | { kind: BulkConfirmAction }
  | { kind: 'SET_CATEGORY' }
  | { kind: 'ADD_TAGS' }
  | { kind: 'RESULT'; result: BulkResult };

/**
 * Lista com seleção e ações em massa (CMP-10), para quem tem `POSTS_EDIT`: "Definir categoria" e
 * "Adicionar tags" valem para o EDITOR (CAT-06.1); Adiar, Cancelar e Apagar só com `POSTS_PUBLISH`
 * (MANAGER), como o servidor confere. A seleção
 * vale entre páginas e zera quando os filtros mudam; "Selecionar todos os N" busca os ids com os
 * mesmos filtros (`GET /posts/ids`).
 */
export function BulkListView({
  locationId,
  canPublish,
  posts,
  total,
  filters,
  timeZone,
  accounts,
}: {
  locationId: string;
  /** Adiar, Cancelar e Apagar (`POSTS_PUBLISH`). */
  canPublish: boolean;
  posts: PostSummary[];
  total: number;
  /** Filtros da lista; a página não conta para a seleção. */
  filters: PostsFilters;
  timeZone: string;
  accounts: Parameters<typeof ListView>[0]['accounts'];
}) {
  const client = useQueryClient();
  const { page: _page, pageSize: _pageSize, ...selectionFilters } = filters;
  const selection = useSelection(`${locationId}:${JSON.stringify(selectionFilters)}`);
  const [dialog, setDialog] = useState<Dialog | null>(null);

  // Posts publicados direto na rede ficam fora da seleção (HIS-02.7).
  const pageIds = posts.filter((post) => !isNativePost(post)).map((post) => post.id);
  const pageSelected = pageIds.length > 0 && pageIds.every((id) => selection.has(id));

  const selectAll = useMutation({
    mutationFn: () => postsApi.ids(locationId, selectionFilters),
    onSuccess: ({ ids, total: found }) => {
      if (found > BULK_MAX_POSTS) {
        toast.error(bulkTooLargeMessage());
        return;
      }
      selection.replace(ids);
    },
    onError: (error) => toast.error(bulkErrorMessage(error)),
  });

  const apply = useMutation({
    mutationFn: (body: BulkBodyInput) => postsApi.bulk(locationId, body),
    onSuccess: (result) => {
      selection.clear();
      setDialog({ kind: 'RESULT', result });
    },
    onError: (error) => toast.error(bulkErrorMessage(error)),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: postsKeys.all(locationId) }),
        client.invalidateQueries({ queryKey: ['post', locationId] }),
        // As contagens de posts por categoria e por tag mudam (CAT-03.5).
        client.invalidateQueries({ queryKey: labelsKeys.all(locationId) }),
      ]);
    },
  });

  const run = (body: BulkBodyInput) => {
    setDialog(null);
    apply.mutate(body);
  };
  const busy = apply.isPending;

  return (
    <>
      <BulkBar
        count={selection.count}
        total={total}
        pageSelected={pageSelected}
        busy={busy}
        loadingAll={selectAll.isPending}
        onTogglePage={() => selection.setMany(pageIds, !pageSelected)}
        onSelectAll={() => selectAll.mutate()}
        onClear={selection.clear}
        {...(canPublish && {
          onShift: () => setDialog({ kind: 'SHIFT' }),
          onCancel: () => setDialog({ kind: 'CANCEL' }),
          onDelete: () => setDialog({ kind: 'DELETE' }),
        })}
        onSetCategory={() => setDialog({ kind: 'SET_CATEGORY' })}
        onAddTags={() => setDialog({ kind: 'ADD_TAGS' })}
      />
      <ListView
        posts={posts}
        timeZone={timeZone}
        accounts={accounts}
        selection={{ has: selection.has, toggle: selection.toggle, disabled: busy }}
      />
      {dialog?.kind === 'SHIFT' && (
        <ShiftDialog
          count={selection.count}
          onClose={() => setDialog(null)}
          onConfirm={({ amount, unit }) => run({ action: 'SHIFT', postIds: selection.ids, amount, unit })}
        />
      )}
      {(dialog?.kind === 'CANCEL' || dialog?.kind === 'DELETE') && (
        <ConfirmBulkDialog
          action={dialog.kind}
          count={selection.count}
          onClose={() => setDialog(null)}
          onConfirm={() => run({ action: dialog.kind, postIds: selection.ids })}
        />
      )}
      {dialog?.kind === 'SET_CATEGORY' && (
        <SetCategoryDialog
          locationId={locationId}
          count={selection.count}
          onClose={() => setDialog(null)}
          onConfirm={(categoryId) => run({ action: 'SET_CATEGORY', postIds: selection.ids, categoryId })}
        />
      )}
      {dialog?.kind === 'ADD_TAGS' && (
        <AddTagsDialog
          locationId={locationId}
          count={selection.count}
          onClose={() => setDialog(null)}
          onConfirm={(tagIds) => run({ action: 'ADD_TAGS', postIds: selection.ids, tagIds })}
        />
      )}
      {dialog?.kind === 'RESULT' && (
        <BulkResultDialog result={dialog.result} onClose={() => setDialog(null)} />
      )}
    </>
  );
}
