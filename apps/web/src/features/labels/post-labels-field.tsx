import type { LabelCategory, LabelTag, PostLabels } from '@crmsociais/shared';
import { CategorySelect, TagsInput, useCategories, useTags } from './labels-ui';

/**
 * "Categoria" e "Tags" do composer (CAT-03.1). No post novo, vão junto na criação; no post salvo
 * (inclusive publicado) e no item da fila, quem usa salva na hora pela rota de labels (CAT-03.2).
 */
export function PostLabelsField({
  locationId,
  value,
  onChange,
  readOnly,
  savesImmediately,
  status,
}: {
  locationId: string;
  value: PostLabels;
  onChange: (next: PostLabels) => void;
  readOnly: boolean;
  /** Post já salvo: a mudança vale na hora, sem o "Salvar". */
  savesImmediately: boolean;
  /** "Salvando…" ou "Marcação salva." do post salvo. */
  status?: string | null;
}) {
  const categories = useCategories(locationId);
  const tags = useTags(locationId);
  const setCategory = (category: LabelCategory | null) => onChange({ ...value, category });
  const setTags = (next: LabelTag[]) => onChange({ ...value, tags: next });
  return (
    <section aria-labelledby="composer-marcacao" className="space-y-3">
      <div>
        <h2 id="composer-marcacao" className="font-semibold">
          Categoria e tags
        </h2>
        <p id="composer-marcacao-dica" className="text-xs text-muted-foreground">
          {savesImmediately
            ? 'Organização interna: muda a qualquer momento, inclusive depois de publicado, e é salva na hora.'
            : 'Organização interna, para filtrar o calendário e comparar o desempenho.'}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor="composer-categoria" className="block font-medium">
            Categoria
          </label>
          <CategorySelect
            id="composer-categoria"
            locationId={locationId}
            categories={categories.data ?? []}
            value={value.category}
            onChange={setCategory}
            disabled={readOnly}
            canCreate={!readOnly}
            aria-describedby="composer-marcacao-dica"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="composer-tags" className="block font-medium">
            Tags
          </label>
          <TagsInput
            id="composer-tags"
            locationId={locationId}
            suggestions={tags.data ?? []}
            value={value.tags}
            onChange={setTags}
            disabled={readOnly}
          />
        </div>
      </div>
      {savesImmediately && (
        <p role="status" className="min-h-4 text-xs text-muted-foreground">
          {status}
        </p>
      )}
    </section>
  );
}
