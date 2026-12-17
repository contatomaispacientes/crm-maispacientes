import { useId, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, Pencil, Plus, Tag, Tags, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  CATEGORIES_PER_LOCATION_MAX,
  LABEL_NAME_MAX,
  type CategoryColor,
  type CategoryItem,
  type CategoryUpdateInput,
  type TagItem,
} from '@crmsociais/shared';
import { PageHeader } from '@/components/page-header';
import { EmptyState, QueryStates } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { useCurrentLocation } from '@/features/location/location-context';
import { useCan } from '@/lib/permissions';
import { labelsApi, labelsKeys } from './labels-api';
import { CategoryDialog, CategoryDot, labelErrorMessage, useCategories, useTags } from './labels-ui';

const postsText = (count: number) => `${count} ${count === 1 ? 'post' : 'posts'}`;

/**
 * "Categorias e tags" da sub-conta (spec 12, seção 3.5): criar, editar, arquivar e apagar
 * categorias (CAT-01.1–01.3); criar, renomear e apagar tags (CAT-02.1, CAT-02.2). Criar e editar
 * exigem `POSTS_EDIT`; arquivar e apagar, `POSTS_PUBLISH` (CAT-06.1).
 */
export function LabelsPage() {
  const location = useCurrentLocation();
  const locationId = location?.id ?? '';
  const can = useCan();
  const archived = location?.status === 'ARCHIVED';
  const canEdit = can('POSTS_EDIT') && !archived;
  const canManage = can('POSTS_PUBLISH') && !archived;
  return (
    <>
      <PageHeader
        title="Categorias e tags"
        description="Organize os posts por tipo de conteúdo e por assunto para filtrar o calendário e comparar o desempenho."
      />
      <div className="space-y-10">
        <CategoriesSection locationId={locationId} canEdit={canEdit} canManage={canManage} />
        <TagsSection locationId={locationId} canEdit={canEdit} canManage={canManage} />
      </div>
    </>
  );
}

type CategoryDialogState =
  { kind: 'create' } | { kind: 'edit'; category: CategoryItem } | { kind: 'delete'; category: CategoryItem };

function CategoriesSection({
  locationId,
  canEdit,
  canManage,
}: {
  locationId: string;
  canEdit: boolean;
  canManage: boolean;
}) {
  const client = useQueryClient();
  const query = useCategories(locationId);
  const [dialog, setDialog] = useState<CategoryDialogState | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: labelsKeys.all(locationId) });

  const create = useMutation({
    mutationFn: (values: { name: string; color: CategoryColor }) =>
      labelsApi.createCategory(locationId, values),
    onSuccess: async (category) => {
      await refresh();
      setDialog(null);
      toast.success(`Categoria “${category.name}” criada.`);
    },
  });
  const update = useMutation({
    mutationFn: ({ id, input }: { id: string; input: CategoryUpdateInput }) =>
      labelsApi.updateCategory(locationId, id, input),
    onSuccess: async (_category, { input }) => {
      await refresh();
      setDialog(null);
      if (input.archived !== undefined)
        toast.success(input.archived ? 'Categoria arquivada.' : 'Categoria desarquivada.');
      else toast.success('Categoria salva.');
    },
    onError: (error, { input }) => {
      // Arquivar e desarquivar são da tabela, sem diálogo: o erro vai em toast.
      if (input.archived !== undefined) toast.error(labelErrorMessage(error));
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => labelsApi.deleteCategory(locationId, id),
    onSuccess: async (result) => {
      await refresh();
      // A cor e o nome somem dos cartões do calendário.
      await client.invalidateQueries({ queryKey: ['posts', locationId] });
      setDialog(null);
      const cleared = result?.postsCleared ?? 0;
      toast.success(
        cleared > 0
          ? `Categoria apagada. ${postsText(cleared)} ${cleared === 1 ? 'ficou' : 'ficaram'} sem categoria.`
          : 'Categoria apagada.',
      );
    },
    onError: (error) => toast.error(labelErrorMessage(error)),
  });

  const full = (query.data?.length ?? 0) >= CATEGORIES_PER_LOCATION_MAX;
  const newButton = canEdit && (
    <Button
      variant="outline"
      disabled={full}
      onClick={() => {
        create.reset();
        setDialog({ kind: 'create' });
      }}
    >
      <Plus aria-hidden />
      Nova categoria
    </Button>
  );

  return (
    <section aria-labelledby="categorias-titulo" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="categorias-titulo" className="text-base font-semibold">
            Categorias
          </h2>
          <p className="text-muted-foreground">
            O tipo de conteúdo do post. Cada post tem no máximo uma categoria.
          </p>
        </div>
        {newButton}
      </div>
      {full && (
        <p className="text-sm text-muted-foreground">
          A sub-conta chegou ao máximo de {CATEGORIES_PER_LOCATION_MAX} categorias (arquivadas incluídas).
        </p>
      )}
      <QueryStates
        query={query}
        isEmpty={(data) => data.length === 0}
        empty={
          <EmptyState
            icon={<Tags aria-hidden className="size-6" />}
            title="Nenhuma categoria ainda"
            description="Crie categorias como “Dica de saúde” ou “Institucional” para ver que tipo de post funciona melhor."
            action={newButton || undefined}
          />
        }
      >
        {(categories) => (
          <div className="rounded-lg border bg-card">
            <Table>
              <caption className="sr-only">Categorias da sub-conta</caption>
              <THead>
                <tr>
                  <Th>Categoria</Th>
                  <Th>Posts</Th>
                  <Th>Situação</Th>
                  {(canEdit || canManage) && (
                    <Th>
                      <span className="sr-only">Ações</span>
                    </Th>
                  )}
                </tr>
              </THead>
              <TBody>
                {categories.map((category) => (
                  <tr key={category.id}>
                    <Td className="font-medium">
                      <span className="inline-flex items-center gap-2">
                        <CategoryDot color={category.color} className="size-3" />
                        {category.name}
                      </span>
                    </Td>
                    <Td className="tabular">{category.postCount}</Td>
                    <Td>
                      {category.archived ? <Badge>Arquivada</Badge> : <Badge tone="success">Ativa</Badge>}
                    </Td>
                    {(canEdit || canManage) && (
                      <Td className="text-right whitespace-nowrap">
                        {canEdit && (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Editar a categoria ${category.name}`}
                            onClick={() => {
                              update.reset();
                              setDialog({ kind: 'edit', category });
                            }}
                          >
                            <Pencil aria-hidden />
                            Editar
                          </Button>
                        )}
                        {canManage && (
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={update.isPending}
                            aria-label={`${category.archived ? 'Desarquivar' : 'Arquivar'} a categoria ${category.name}`}
                            onClick={() =>
                              update.mutate({ id: category.id, input: { archived: !category.archived } })
                            }
                          >
                            {category.archived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
                            {category.archived ? 'Desarquivar' : 'Arquivar'}
                          </Button>
                        )}
                        {canManage && (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Apagar a categoria ${category.name}`}
                            onClick={() => setDialog({ kind: 'delete', category })}
                          >
                            <Trash2 aria-hidden />
                            Apagar
                          </Button>
                        )}
                      </Td>
                    )}
                  </tr>
                ))}
              </TBody>
            </Table>
          </div>
        )}
      </QueryStates>

      {dialog?.kind === 'create' && (
        <CategoryDialog
          title="Nova categoria"
          submitLabel="Criar categoria"
          pending={create.isPending}
          error={create.isError ? labelErrorMessage(create.error) : null}
          onSubmit={(values) => create.mutate(values)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'edit' && (
        <CategoryDialog
          title="Editar categoria"
          submitLabel="Salvar"
          initial={{ name: dialog.category.name, color: dialog.category.color }}
          pending={update.isPending}
          error={update.isError ? labelErrorMessage(update.error) : null}
          onSubmit={(values) => {
            const input: CategoryUpdateInput = {
              ...(values.name !== dialog.category.name && { name: values.name }),
              ...(values.color !== dialog.category.color && { color: values.color }),
            };
            if (Object.keys(input).length === 0) setDialog(null);
            else update.mutate({ id: dialog.category.id, input });
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDelete
          title={`Apagar a categoria “${dialog.category.name}”?`}
          description={
            dialog.category.postCount > 0
              ? `${postsText(dialog.category.postCount)} ${dialog.category.postCount === 1 ? 'ficará' : 'ficarão'} sem categoria. Os posts não são apagados.`
              : 'Nenhum post usa esta categoria.'
          }
          button="Apagar categoria"
          pending={remove.isPending}
          onConfirm={() => remove.mutate(dialog.category.id)}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}

type TagDialogState =
  { kind: 'create' } | { kind: 'rename'; tag: TagItem } | { kind: 'delete'; tag: TagItem };

function TagsSection({
  locationId,
  canEdit,
  canManage,
}: {
  locationId: string;
  canEdit: boolean;
  canManage: boolean;
}) {
  const client = useQueryClient();
  const query = useTags(locationId);
  const [dialog, setDialog] = useState<TagDialogState | null>(null);
  const refresh = async () => {
    await client.invalidateQueries({ queryKey: labelsKeys.all(locationId) });
    await client.invalidateQueries({ queryKey: ['posts', locationId] });
  };

  const create = useMutation({
    mutationFn: (name: string) => labelsApi.createTag(locationId, { name }),
    onSuccess: async (tag) => {
      await refresh();
      setDialog(null);
      toast.success(`Tag “${tag.name}” criada.`);
    },
  });
  const rename = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => labelsApi.renameTag(locationId, id, { name }),
    onSuccess: async () => {
      await refresh();
      setDialog(null);
      toast.success('Tag renomeada.');
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => labelsApi.deleteTag(locationId, id),
    onSuccess: async () => {
      await refresh();
      setDialog(null);
      toast.success('Tag apagada.');
    },
    onError: (error) => toast.error(labelErrorMessage(error)),
  });

  const newButton = canEdit && (
    <Button
      variant="outline"
      onClick={() => {
        create.reset();
        setDialog({ kind: 'create' });
      }}
    >
      <Plus aria-hidden />
      Nova tag
    </Button>
  );

  return (
    <section aria-labelledby="tags-titulo" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="tags-titulo" className="text-base font-semibold">
            Tags
          </h2>
          <p className="text-muted-foreground">
            Assuntos que cruzam categorias. Um post pode ter até 10 tags; também dá para criá-las no composer.
          </p>
        </div>
        {newButton}
      </div>
      <QueryStates
        query={query}
        isEmpty={(data) => data.length === 0}
        empty={
          <EmptyState
            icon={<Tag aria-hidden className="size-6" />}
            title="Nenhuma tag ainda"
            description="Tags como “cardiologia” ou “campanha-novembro” ajudam a encontrar e comparar posts."
            action={newButton || undefined}
          />
        }
      >
        {(tags) => (
          <div className="rounded-lg border bg-card">
            <Table>
              <caption className="sr-only">Tags da sub-conta</caption>
              <THead>
                <tr>
                  <Th>Tag</Th>
                  <Th>Posts</Th>
                  {(canEdit || canManage) && (
                    <Th>
                      <span className="sr-only">Ações</span>
                    </Th>
                  )}
                </tr>
              </THead>
              <TBody>
                {tags.map((tag) => (
                  <tr key={tag.id}>
                    <Td className="font-medium">{tag.name}</Td>
                    <Td className="tabular">{tag.postCount}</Td>
                    {(canEdit || canManage) && (
                      <Td className="text-right whitespace-nowrap">
                        {canEdit && (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Renomear a tag ${tag.name}`}
                            onClick={() => {
                              rename.reset();
                              setDialog({ kind: 'rename', tag });
                            }}
                          >
                            <Pencil aria-hidden />
                            Renomear
                          </Button>
                        )}
                        {canManage && (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Apagar a tag ${tag.name}`}
                            onClick={() => setDialog({ kind: 'delete', tag })}
                          >
                            <Trash2 aria-hidden />
                            Apagar
                          </Button>
                        )}
                      </Td>
                    )}
                  </tr>
                ))}
              </TBody>
            </Table>
          </div>
        )}
      </QueryStates>

      {dialog?.kind === 'create' && (
        <TagNameDialog
          title="Nova tag"
          submitLabel="Criar tag"
          pending={create.isPending}
          error={create.isError ? labelErrorMessage(create.error) : null}
          onSubmit={(name) => create.mutate(name)}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'rename' && (
        <TagNameDialog
          title="Renomear tag"
          submitLabel="Salvar"
          initial={dialog.tag.name}
          pending={rename.isPending}
          error={rename.isError ? labelErrorMessage(rename.error) : null}
          onSubmit={(name) =>
            name === dialog.tag.name ? setDialog(null) : rename.mutate({ id: dialog.tag.id, name })
          }
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDelete
          title={`Apagar a tag “${dialog.tag.name}”?`}
          description={
            dialog.tag.postCount > 0
              ? `A tag sai de ${postsText(dialog.tag.postCount)}. Os posts não são apagados.`
              : 'Nenhum post usa esta tag.'
          }
          button="Apagar tag"
          pending={remove.isPending}
          onConfirm={() => remove.mutate(dialog.tag.id)}
          onClose={() => setDialog(null)}
        />
      )}
    </section>
  );
}

function TagNameDialog({
  title,
  submitLabel,
  initial = '',
  pending,
  error,
  onSubmit,
  onClose,
}: {
  title: string;
  submitLabel: string;
  initial?: string;
  pending: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(initial);
  const [empty, setEmpty] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim().replace(/^#+/, '').trim();
    if (!trimmed) {
      setEmpty(true);
      return;
    }
    onSubmit(trimmed);
  };
  const shownError = empty ? 'Informe o nome da tag.' : error;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader
          title={title}
          description="Sem # no começo. Maiúsculas e acentos não diferenciam tags."
        />
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-name`} className="font-medium">
              Nome
            </label>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={LABEL_NAME_MAX + 1}
              autoComplete="off"
              aria-invalid={shownError ? true : undefined}
              aria-describedby={shownError ? `${id}-error` : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setEmpty(false);
              }}
            />
          </div>
          {shownError && (
            <p id={`${id}-error`} role="alert" className="text-destructive">
              {shownError}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Voltar
              </Button>
            </DialogClose>
            <Button type="submit" disabled={pending} aria-busy={pending}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ConfirmDelete({
  title,
  description,
  button,
  pending,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  button: string;
  pending: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent title={title} description={description}>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline">Voltar</Button>
          </AlertDialogCancel>
          <Button variant="destructive" disabled={pending} onClick={onConfirm}>
            <Trash2 aria-hidden />
            {button}
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
