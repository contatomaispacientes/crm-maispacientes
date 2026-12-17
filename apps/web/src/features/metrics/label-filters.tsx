import {
  CATEGORY_COLOR_HEX,
  NO_CATEGORY,
  NO_CATEGORY_LABEL,
  POST_ORIGIN_LABELS,
  POST_ORIGINS,
  TAG_FILTER_MAX,
  type CategoryColor,
  type CategoryItem,
  type PostOrigin,
  type TagItem,
} from '@crmsociais/shared';
import { CheckRow, FilterButton, toggle } from '@/features/posts/calendar/calendar-toolbar';
import type { MetricsState } from './metrics-url';

/** Bolinha da cor da categoria; o nome vai sempre em texto ao lado. */
export function CategoryDot({ color }: { color: CategoryColor | null }) {
  return (
    <span
      aria-hidden
      className="inline-block size-2.5 shrink-0 rounded-full border border-border"
      style={color ? { backgroundColor: CATEGORY_COLOR_HEX[color], borderColor: 'transparent' } : undefined}
    />
  );
}

/**
 * Filtros de categoria (com "Sem categoria" e as arquivadas), tags e origem das Estatísticas
 * (CAT-05.1). Ficam na URL pela página.
 */
export function LabelFilters({
  state,
  categories,
  tags,
  onChange,
}: {
  state: Pick<MetricsState, 'categoryIds' | 'tagIds' | 'origins'>;
  categories: CategoryItem[];
  tags: TagItem[];
  onChange: (patch: Partial<Pick<MetricsState, 'categoryIds' | 'tagIds' | 'origins'>>) => void;
}) {
  const tagsFull = state.tagIds.length >= TAG_FILTER_MAX;
  return (
    <>
      <FilterButton label="Categoria" count={state.categoryIds.length}>
        <fieldset>
          <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Categoria</legend>
          <CheckRow
            checked={state.categoryIds.includes(NO_CATEGORY)}
            onChange={() => onChange({ categoryIds: toggle(state.categoryIds, NO_CATEGORY) })}
          >
            <CategoryDot color={null} />
            <span className="flex-1">{NO_CATEGORY_LABEL}</span>
          </CheckRow>
          {categories.map((category) => (
            <CheckRow
              key={category.id}
              checked={state.categoryIds.includes(category.id)}
              onChange={() => onChange({ categoryIds: toggle(state.categoryIds, category.id) })}
            >
              <CategoryDot color={category.color} />
              <span className="min-w-0 flex-1 truncate">{category.name}</span>
              {category.archived && <span className="text-xs text-muted-foreground">Arquivada</span>}
            </CheckRow>
          ))}
        </fieldset>
      </FilterButton>

      <FilterButton label="Tags" count={state.tagIds.length}>
        <fieldset>
          <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">
            Tags (posts com qualquer uma)
          </legend>
          {tags.length === 0 && <p className="px-2 py-1.5 text-muted-foreground">Nenhuma tag criada.</p>}
          {tags.map((tag) => {
            const checked = state.tagIds.includes(tag.id);
            return (
              <CheckRow
                key={tag.id}
                checked={checked}
                disabled={!checked && tagsFull}
                onChange={() => onChange({ tagIds: toggle(state.tagIds, tag.id) })}
              >
                <span className="min-w-0 flex-1 truncate">{tag.name}</span>
              </CheckRow>
            );
          })}
        </fieldset>
      </FilterButton>

      <FilterButton label="Origem" count={state.origins.length}>
        <fieldset>
          <legend className="px-2 pb-1 text-xs font-medium text-muted-foreground">Origem do post</legend>
          {POST_ORIGINS.map((origin: PostOrigin) => (
            <CheckRow
              key={origin}
              checked={state.origins.includes(origin)}
              onChange={() => onChange({ origins: toggle(state.origins, origin) })}
            >
              {POST_ORIGIN_LABELS[origin]}
            </CheckRow>
          ))}
        </fieldset>
      </FilterButton>
    </>
  );
}
