import { useId, useState, type FormEvent } from 'react';
import { NO_CATEGORY, type LabelTag } from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Select } from '@/components/ui/select';
import { TagsInput, useCategories, useTags } from './labels-ui';

const postsCount = (count: number) => `${count} ${count === 1 ? 'post' : 'posts'}`;

/**
 * "Definir categoria" em massa (CAT-03.5): uma categoria ativa ou "Sem categoria" (as arquivadas
 * não aparecem, CAT-01.2).
 */
export function SetCategoryDialog({
  locationId,
  count,
  onConfirm,
  onClose,
}: {
  locationId: string;
  count: number;
  onConfirm: (categoryId: string | null) => void;
  onClose: () => void;
}) {
  const id = useId();
  const categories = useCategories(locationId);
  const active = (categories.data ?? []).filter((category) => !category.archived);
  const [value, setValue] = useState('');
  const [error, setError] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value === '') {
      setError(true);
      return;
    }
    onConfirm(value === NO_CATEGORY ? null : value);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader
          title={`Definir categoria de ${postsCount(count)}`}
          description="A categoria escolhida substitui a atual de cada post. Vale também para posts já publicados."
        />
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-category`} className="font-medium">
              Categoria
            </label>
            <Select
              id={`${id}-category`}
              value={value}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(event) => {
                setValue(event.target.value);
                setError(false);
              }}
            >
              <option value="">Escolha…</option>
              <option value={NO_CATEGORY}>Sem categoria</option>
              {active.map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
            </Select>
            {error && (
              <p id={`${id}-error`} role="alert" className="text-destructive">
                Escolha uma categoria ou “Sem categoria”.
              </p>
            )}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" size="lg">
                Voltar
              </Button>
            </DialogClose>
            <Button type="submit" size="lg">
              Definir em {postsCount(count)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** "Adicionar tags" em massa (CAT-03.5): junta às tags que cada post já tem, até 10 por vez. */
export function AddTagsDialog({
  locationId,
  count,
  onConfirm,
  onClose,
}: {
  locationId: string;
  count: number;
  onConfirm: (tagIds: string[]) => void;
  onClose: () => void;
}) {
  const id = useId();
  const tags = useTags(locationId);
  const [value, setValue] = useState<LabelTag[]>([]);
  const [error, setError] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value.length === 0) {
      setError(true);
      return;
    }
    onConfirm(value.map((tag) => tag.id));
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader
          title={`Adicionar tags a ${postsCount(count)}`}
          description="As tags entram junto com as que cada post já tem. Um post fica com no máximo 10."
        />
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-tags`} className="font-medium">
              Tags
            </label>
            <TagsInput
              id={`${id}-tags`}
              locationId={locationId}
              suggestions={tags.data ?? []}
              value={value}
              aria-describedby={error ? `${id}-error` : undefined}
              onChange={(next) => {
                setValue(next);
                setError(false);
              }}
            />
            {error && (
              <p id={`${id}-error`} role="alert" className="text-destructive">
                Digite ao menos uma tag e tecle Enter.
              </p>
            )}
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" size="lg">
                Voltar
              </Button>
            </DialogClose>
            <Button type="submit" size="lg">
              Adicionar a {postsCount(count)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
