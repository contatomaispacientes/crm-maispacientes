import { useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader, X } from 'lucide-react';
import {
  CATEGORY_COLOR_HEX,
  CATEGORY_COLOR_LABELS,
  CATEGORY_COLORS,
  LABEL_NAME_MAX,
  labelKey,
  NO_CATEGORY,
  POST_ORIGIN_LABELS,
  stripTagHash,
  TAGS_PER_POST_MAX,
  type CategoryColor,
  type CategoryItem,
  type LabelCategory,
  type LabelTag,
  type PostLabels,
  type PostOrigin,
  type TagItem,
} from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { postErrorMessage } from '@/features/posts/post-errors';
import { cn } from '@/lib/utils';
import { labelsApi, labelsKeys } from './labels-api';

export const EMPTY_LABELS: PostLabels = { category: null, tags: [] };

/** Texto de um erro das rotas de categorias e tags (os códigos da spec 12 já estão nos de posts). */
export const labelErrorMessage = (error: unknown) => postErrorMessage(error);

/** Categorias da sub-conta (arquivadas incluídas), por nome. */
export function useCategories(locationId: string, enabled = true) {
  return useQuery({
    queryKey: labelsKeys.categories(locationId),
    queryFn: ({ signal }) => labelsApi.listCategories(locationId, signal),
    enabled: Boolean(locationId) && enabled,
    select: (data) => data.items,
    staleTime: 30_000,
  });
}

/** Tags da sub-conta, por nome. */
export function useTags(locationId: string, enabled = true) {
  return useQuery({
    queryKey: labelsKeys.tags(locationId),
    queryFn: ({ signal }) => labelsApi.listTags(locationId, signal),
    enabled: Boolean(locationId) && enabled,
    select: (data) => data.items,
    staleTime: 30_000,
  });
}

/**
 * Ids de categoria e tag de um filtro (URL) que ainda existem na sub-conta (CAT-06.2): um link
 * antigo com categoria ou tag apagada não pode quebrar a tela. As listas trazem as arquivadas;
 * "Sem categoria" sempre vale. Enquanto as listas carregam, `ready` é falso e a tela não consulta;
 * se a lista falhar, os ids seguem como estão (o servidor decide).
 */
export function useKnownLabelIds(
  locationId: string,
  categoryIds: readonly string[],
  tagIds: readonly string[],
) {
  const categories = useCategories(locationId);
  const tags = useTags(locationId);
  const needCategories = categoryIds.some((id) => id !== NO_CATEGORY);
  const needTags = tagIds.length > 0;
  const knownCategories = categories.data ? new Set(categories.data.map((item) => item.id)) : null;
  const knownTags = tags.data ? new Set(tags.data.map((item) => item.id)) : null;
  const cleanCategoryIds = knownCategories
    ? categoryIds.filter((id) => id === NO_CATEGORY || knownCategories.has(id))
    : [...categoryIds];
  const cleanTagIds = knownTags ? tagIds.filter((id) => knownTags.has(id)) : [...tagIds];
  return {
    categories,
    tags,
    ready: (!needCategories || !categories.isPending) && (!needTags || !tags.isPending),
    stale: cleanCategoryIds.length !== categoryIds.length || cleanTagIds.length !== tagIds.length,
    categoryIds: cleanCategoryIds,
    tagIds: cleanTagIds,
  };
}

/** Bolinha da cor da categoria; o nome vai junto em texto ou no rótulo acessível. */
export function CategoryDot({ color, className }: { color: CategoryColor; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block size-2.5 shrink-0 rounded-full', className)}
      style={{ backgroundColor: CATEGORY_COLOR_HEX[color] }}
    />
  );
}

/** Categoria com a bolinha, ou "Sem categoria". */
export function CategoryName({ category }: { category: LabelCategory | null | undefined }) {
  if (!category) return <span className="text-muted-foreground">Sem categoria</span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <CategoryDot color={category.color} />
      <span className="truncate">{category.name}</span>
    </span>
  );
}

/** Tags como chips: até `max` e "+N" com as demais no `title` e no texto acessível (CAT-04.1). */
export function TagChips({ tags, max = 2 }: { tags: readonly LabelTag[]; max?: number }) {
  if (tags.length === 0) return <span className="text-muted-foreground">Sem tags</span>;
  const shown = tags.slice(0, max);
  const rest = tags.slice(max);
  return (
    <ul aria-label="Tags" className="flex flex-wrap items-center gap-1">
      {shown.map((tag) => (
        <li key={tag.id} className="rounded-full bg-secondary px-2 py-0.5 text-xs whitespace-nowrap">
          {tag.name}
        </li>
      ))}
      {rest.length > 0 && (
        <li className="text-xs text-muted-foreground" title={rest.map((tag) => tag.name).join(', ')}>
          <span aria-hidden>+{rest.length}</span>
          <span className="sr-only">e mais {rest.map((tag) => tag.name).join(', ')}</span>
        </li>
      )}
    </ul>
  );
}

/** Origem do post em pt-BR (CAT-03.6), como o servidor calcula; "—" se a resposta não trouxer. */
export function originLabel(post: { origin?: PostOrigin }): string {
  return post.origin ? POST_ORIGIN_LABELS[post.origin] : '—';
}

/** Escolha da cor na paleta fixa (decisão 5): rádios com a bolinha e o nome da cor. */
export function ColorPicker({
  value,
  onChange,
  disabled,
}: {
  value: CategoryColor;
  onChange: (color: CategoryColor) => void;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="space-y-1.5">
      <legend className="mb-1.5 font-medium">Cor</legend>
      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {CATEGORY_COLORS.map((color) => (
          <label
            key={color}
            className={cn(
              'flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-accent has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/30',
            )}
          >
            <input
              type="radio"
              name={name}
              value={color}
              className="sr-only"
              checked={value === color}
              onChange={() => onChange(color)}
            />
            <CategoryDot color={color} className="size-3.5" />
            {CATEGORY_COLOR_LABELS[color]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Formulário de categoria (nome e cor), da tela "Categorias e tags" e do "Nova categoria" do
 * composer (CAT-01.1, CAT-01.2). O nome repetido volta do servidor como `CATEGORY_NAME_TAKEN`.
 */
export function CategoryDialog({
  title,
  submitLabel,
  initial,
  pending,
  error,
  onSubmit,
  onClose,
}: {
  title: string;
  submitLabel: string;
  initial?: { name: string; color: CategoryColor };
  pending: boolean;
  error: string | null;
  onSubmit: (values: { name: string; color: CategoryColor }) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(initial?.name ?? '');
  const [color, setColor] = useState<CategoryColor>(initial?.color ?? 'BLUE');
  const [nameError, setNameError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // O submit do diálogo não pode chegar ao formulário do composer, que fica por trás no React.
    event.stopPropagation();
    const trimmed = name.trim();
    if (trimmed.length === 0) {
      setNameError('Informe o nome da categoria.');
      return;
    }
    onSubmit({ name: trimmed, color });
  };
  const shownError = nameError ?? error;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader title={title} />
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-name`} className="font-medium">
              Nome
            </label>
            <Input
              id={`${id}-name`}
              value={name}
              maxLength={LABEL_NAME_MAX}
              autoComplete="off"
              aria-invalid={shownError ? true : undefined}
              aria-describedby={shownError ? `${id}-error` : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setNameError(null);
              }}
            />
          </div>
          <ColorPicker value={color} onChange={setColor} />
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
              {pending && <Loader aria-hidden className="animate-spin" />}
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Nova categoria" fora da tela de categorias (composer): cria e devolve a categoria criada. */
export function NewCategoryDialog({
  locationId,
  onCreated,
  onClose,
}: {
  locationId: string;
  onCreated: (category: CategoryItem) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: (values: { name: string; color: CategoryColor }) =>
      labelsApi.createCategory(locationId, values),
    onSuccess: (category) => {
      void client.invalidateQueries({ queryKey: labelsKeys.all(locationId) });
      onCreated(category);
    },
  });
  return (
    <CategoryDialog
      title="Nova categoria"
      submitLabel="Criar categoria"
      pending={create.isPending}
      error={create.isError ? labelErrorMessage(create.error) : null}
      onSubmit={(values) => create.mutate(values)}
      onClose={onClose}
    />
  );
}

const NEW_CATEGORY = '__nova__';

/**
 * Escolha da categoria (CAT-03.1): "Sem categoria", as ativas e, se o post já tem uma arquivada,
 * ela também (CAT-01.2). "Nova categoria" abre o formulário curto.
 */
export function CategorySelect({
  id,
  locationId,
  categories,
  value,
  onChange,
  disabled,
  canCreate,
  'aria-describedby': describedBy,
}: {
  id: string;
  locationId: string;
  categories: readonly CategoryItem[];
  value: LabelCategory | null;
  onChange: (category: LabelCategory | null) => void;
  disabled?: boolean;
  canCreate: boolean;
  'aria-describedby'?: string;
}) {
  const [creating, setCreating] = useState(false);
  const options = categories.filter((category) => !category.archived || category.id === value?.id);
  const known = value && !options.some((category) => category.id === value.id) ? [value] : [];
  const byId = new Map(categories.map((category) => [category.id, category]));
  return (
    <>
      <div className="flex items-center gap-2">
        {value && <CategoryDot color={value.color} className="size-3" />}
        <select
          id={id}
          data-slot="select"
          aria-describedby={describedBy}
          disabled={disabled}
          className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
          value={value?.id ?? ''}
          onChange={(event) => {
            const next = event.target.value;
            if (next === NEW_CATEGORY) {
              setCreating(true);
              return;
            }
            if (next === '') return onChange(null);
            const category = byId.get(next) ?? known.find((item) => item.id === next);
            if (category) onChange({ id: category.id, name: category.name, color: category.color });
          }}
        >
          <option value="">Sem categoria</option>
          {[...known, ...options].map((category) => (
            <option key={category.id} value={category.id}>
              {byId.get(category.id)?.archived ? `${category.name} (arquivada)` : category.name}
            </option>
          ))}
          {canCreate && <option value={NEW_CATEGORY}>+ Nova categoria…</option>}
        </select>
      </div>
      {creating && (
        <NewCategoryDialog
          locationId={locationId}
          onClose={() => setCreating(false)}
          onCreated={(category) => {
            setCreating(false);
            onChange({ id: category.id, name: category.name, color: category.color });
          }}
        />
      )}
    </>
  );
}

/**
 * Campo de tags com chips (CAT-02.1): Enter ou vírgula cria a tag ou reaproveita a existente pelo
 * nome (sem diferenciar maiúsculas nem acentos), pela rota `tags/resolve`. Até 10.
 */
export function TagsInput({
  id,
  locationId,
  suggestions,
  value,
  onChange,
  disabled,
  max = TAGS_PER_POST_MAX,
  'aria-describedby': describedBy,
}: {
  id: string;
  locationId: string;
  suggestions: readonly TagItem[];
  value: readonly LabelTag[];
  onChange: (tags: LabelTag[]) => void;
  disabled?: boolean;
  max?: number;
  'aria-describedby'?: string;
}) {
  const client = useQueryClient();
  const listId = useId();
  const errorId = useId();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const resolve = useMutation({
    mutationFn: (names: string[]) => labelsApi.resolveTags(locationId, names),
    onSuccess: () => void client.invalidateQueries({ queryKey: labelsKeys.tags(locationId) }),
  });
  const full = value.length >= max;

  const commit = async () => {
    const names = text
      .split(',')
      .map(stripTagHash)
      .filter((name) => labelKey(name) !== '');
    if (names.length === 0) return;
    const have = new Set(value.map((tag) => labelKey(tag.name)));
    const byKey = new Map(suggestions.map((tag) => [labelKey(tag.name), tag]));
    const added: LabelTag[] = [];
    const missing: string[] = [];
    for (const name of names) {
      const key = labelKey(name);
      if (have.has(key)) continue;
      have.add(key);
      const existing = byKey.get(key);
      if (existing) added.push({ id: existing.id, name: existing.name });
      else missing.push(name);
    }
    if (value.length + added.length + missing.length > max) {
      setError(`Um post pode ter no máximo ${max} tags.`);
      return;
    }
    if (names.some((name) => name.length > LABEL_NAME_MAX)) {
      setError(`Cada tag pode ter até ${LABEL_NAME_MAX} caracteres.`);
      return;
    }
    setError(null);
    let created: LabelTag[] = [];
    if (missing.length > 0) {
      try {
        created = (await resolve.mutateAsync(missing)).tags;
      } catch (caught) {
        setError(labelErrorMessage(caught));
        return;
      }
    }
    const ids = new Set(value.map((tag) => tag.id));
    const next = [...value];
    for (const tag of [...added, ...created]) {
      if (ids.has(tag.id)) continue;
      ids.add(tag.id);
      next.push({ id: tag.id, name: tag.name });
    }
    setText('');
    onChange(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      void commit();
    } else if (event.key === 'Backspace' && text === '' && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  const describedByAll = [describedBy, error ? errorId : undefined].filter(Boolean).join(' ') || undefined;
  return (
    <div className="space-y-1.5">
      <div
        className={cn(
          'flex min-h-9 flex-wrap items-center gap-1.5 rounded-md border border-input bg-card px-2 py-1 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/30',
          disabled && 'opacity-50',
        )}
      >
        {value.length > 0 && (
          <ul aria-label="Tags escolhidas" className="contents">
            {value.map((tag) => (
              <li
                key={tag.id}
                className="inline-flex items-center gap-1 rounded-full bg-secondary py-0.5 pr-1 pl-2 text-xs"
              >
                {tag.name}
                {!disabled && (
                  <button
                    type="button"
                    aria-label={`Remover a tag ${tag.name}`}
                    className="grid size-4 place-items-center rounded-full text-muted-foreground outline-none hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onChange(value.filter((item) => item.id !== tag.id))}
                  >
                    <X aria-hidden className="size-3" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <input
          id={id}
          list={listId}
          value={text}
          disabled={disabled || full || resolve.isPending}
          placeholder={full ? `Máximo de ${max} tags` : 'Digite e tecle Enter'}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedByAll}
          className="h-7 min-w-32 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
          onChange={(event) => {
            setText(event.target.value);
            setError(null);
          }}
          onKeyDown={onKeyDown}
        />
        {resolve.isPending && <Loader aria-label="Salvando a tag" className="size-4 animate-spin" />}
        <datalist id={listId}>
          {suggestions
            .filter((tag) => !value.some((item) => item.id === tag.id))
            .map((tag) => (
              <option key={tag.id} value={tag.name} />
            ))}
        </datalist>
      </div>
      {error && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
