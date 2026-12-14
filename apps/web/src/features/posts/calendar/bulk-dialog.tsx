import { useId, useState, type FormEvent } from 'react';
import { BULK_FAILURE_MESSAGES, BULK_MAX_POSTS, type BulkResult } from '@crmsociais/shared';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Table, TBody, Td, Th, THead } from '@/components/ui/table';
import { ApiError } from '@/lib/http';
import { postErrorMessage } from '../post-errors';

export type ShiftUnit = 'DAYS' | 'HOURS' | 'MINUTES';
export type BulkConfirmAction = 'CANCEL' | 'DELETE';

/** "1 post" / "3 posts". */
export const postsCount = (count: number) => `${count} ${count === 1 ? 'post' : 'posts'}`;

/** Texto do limite de 500 (CMP-10.5), o mesmo do 422 `BULK_TOO_LARGE`. */
export function bulkTooLargeMessage(max: number = BULK_MAX_POSTS): string {
  return `Dá para aplicar uma ação em massa a até ${max} posts por vez. Use os filtros para selecionar menos.`;
}

/** Erro da ação em massa inteira (422 `BULK_TOO_LARGE`, 429 `RATE_LIMITED` e os gerais). */
export function bulkErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.code === 'BULK_TOO_LARGE') {
    const max = (error.details as { max?: unknown } | undefined)?.max;
    return bulkTooLargeMessage(typeof max === 'number' ? max : BULK_MAX_POSTS);
  }
  return postErrorMessage(error);
}

const UNIT_LABELS: Record<ShiftUnit, string> = { DAYS: 'Dias', HOURS: 'Horas', MINUTES: 'Minutos' };
const MAX_AMOUNT = 365;

/**
 * "Adiar" (CMP-10.2): quantidade, unidade e direção. Para trás vira `amount` negativo, como o
 * `BulkBody` espera. Em dias, o servidor mantém a hora local (horário de verão).
 */
export function ShiftDialog({
  count,
  onConfirm,
  onClose,
}: {
  count: number;
  onConfirm: (shift: { amount: number; unit: ShiftUnit }) => void;
  onClose: () => void;
}) {
  const id = useId();
  const [amount, setAmount] = useState('1');
  const [unit, setUnit] = useState<ShiftUnit>('DAYS');
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = Number(amount);
    if (!Number.isInteger(value) || value < 1 || value > MAX_AMOUNT) {
      setError(`Informe um número inteiro de 1 a ${MAX_AMOUNT}.`);
      return;
    }
    onConfirm({ amount: direction === 'back' ? -value : value, unit });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader
          title={`Adiar ${postsCount(count)}`}
          description={`Cada um dos ${postsCount(count)} selecionados muda de horário. Em dias, a hora local continua a mesma.`}
        />
        <form className="grid gap-4" onSubmit={submit} noValidate>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <label htmlFor={`${id}-amount`} className="font-medium">
                Quantidade
              </label>
              <Input
                id={`${id}-amount`}
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_AMOUNT}
                step={1}
                value={amount}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
                onChange={(event) => {
                  setAmount(event.target.value);
                  setError(null);
                }}
              />
            </div>
            <div className="grid gap-1.5">
              <label htmlFor={`${id}-unit`} className="font-medium">
                Unidade
              </label>
              <Select
                id={`${id}-unit`}
                value={unit}
                onChange={(event) => setUnit(event.target.value as ShiftUnit)}
              >
                {(Object.keys(UNIT_LABELS) as ShiftUnit[]).map((key) => (
                  <option key={key} value={key}>
                    {UNIT_LABELS[key]}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          {error && (
            <p id={`${id}-error`} role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 font-medium">Direção</legend>
            {(
              [
                ['forward', 'Para frente (mais tarde)'],
                ['back', 'Para trás (mais cedo)'],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="flex cursor-pointer items-center gap-2">
                <input
                  type="radio"
                  name={`${id}-direction`}
                  value={value}
                  className="size-4 accent-primary"
                  checked={direction === value}
                  onChange={() => setDirection(value)}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" size="lg">
                Voltar
              </Button>
            </DialogClose>
            <Button type="submit" size="lg">
              Adiar {postsCount(count)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const CONFIRM_TEXT: Record<
  BulkConfirmAction,
  { title: (count: number) => string; description: string; button: (count: number) => string }
> = {
  CANCEL: {
    title: (count) => `Cancelar ${postsCount(count)}?`,
    description:
      'Os destinos que ainda não saíram deixam de ser publicados. O que já foi publicado continua na rede.',
    button: (count) => `Cancelar ${postsCount(count)}`,
  },
  DELETE: {
    title: (count) => `Apagar ${postsCount(count)}?`,
    description:
      'Os posts somem do calendário e da lista. Post com destino agendado, retido ou em publicação não é apagado: cancele antes.',
    button: (count) => `Apagar ${postsCount(count)}`,
  },
};

/** Confirmação de "Cancelar" e "Apagar" com a quantidade (CMP-10.3). */
export function ConfirmBulkDialog({
  action,
  count,
  onConfirm,
  onClose,
}: {
  action: BulkConfirmAction;
  count: number;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const text = CONFIRM_TEXT[action];
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent title={text.title(count)} description={text.description}>
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="outline" size="lg">
              Voltar
            </Button>
          </AlertDialogCancel>
          <Button variant="destructive" size="lg" onClick={onConfirm}>
            {text.button(count)}
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Resultado da ação em massa (CMP-10.4): "X de Y atualizados" e os que falharam, com o motivo. */
export function BulkResultDialog({ result, onClose }: { result: BulkResult; onClose: () => void }) {
  const failed = result.failed;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[min(40rem,calc(100vw-2rem))]">
        <DialogHeader
          title={`${result.succeeded} de ${result.total} atualizados`}
          description={
            failed.length === 0
              ? 'A ação foi aplicada a todos os posts selecionados.'
              : `${failed.length === 1 ? 'Um post não pôde' : `${failed.length} posts não puderam`} receber a ação. Os demais foram atualizados.`
          }
        />
        {failed.length > 0 && (
          <Table aria-label="Posts que não foram atualizados">
            <THead>
              <tr>
                <Th>Post</Th>
                <Th>Motivo</Th>
              </tr>
            </THead>
            <TBody>
              {failed.map((item) => (
                <tr key={item.postId}>
                  <Td className="max-w-56">
                    {item.captionPreview ? (
                      <span className="line-clamp-2 break-words">{item.captionPreview}</span>
                    ) : (
                      <span className="text-muted-foreground italic">Sem legenda</span>
                    )}
                  </Td>
                  <Td>
                    <p>{item.message || BULK_FAILURE_MESSAGES[item.code]}</p>
                    <p className="text-xs text-muted-foreground">
                      Código: <code>{item.code}</code>
                    </p>
                  </Td>
                </tr>
              ))}
            </TBody>
          </Table>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button size="lg">Entendi</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
