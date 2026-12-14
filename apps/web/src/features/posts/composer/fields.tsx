import type { ComponentProps } from 'react';
import { CircleAlert } from 'lucide-react';
import { PLATFORM_LABELS } from '@crmsociais/shared';
import { cn } from '@/lib/utils';
import { tightestLimit, type TextLimit } from './composer-form';

const number = new Intl.NumberFormat('pt-BR');

export function TextArea({ className, ...props }: ComponentProps<'textarea'>) {
  return (
    <textarea
      className={cn(
        'flex min-h-28 w-full rounded-md border border-input bg-card px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  );
}

/**
 * Contador de caracteres contra o limite mais apertado das redes (CMP-04.5). Sem rede escolhida,
 * mostra só a contagem.
 */
export function CharCounter({
  id,
  text,
  limits,
}: {
  id: string;
  text: string;
  limits: readonly TextLimit[];
}) {
  const tightest = tightestLimit(text, limits);
  if (!tightest) {
    return (
      <p id={id} className="text-xs text-muted-foreground tabular">
        {number.format([...text].length)} caracteres
      </p>
    );
  }
  const { limit, used } = tightest;
  const over = used > limit.max;
  const unit = limit.count === 'utf8bytes' ? 'bytes' : 'caracteres';
  return (
    <p
      id={id}
      className={cn('text-xs tabular', over ? 'font-medium text-destructive' : 'text-muted-foreground')}
    >
      {number.format(used)} / {number.format(limit.max)} {unit} · limite do {PLATFORM_LABELS[limit.platform]}
    </p>
  );
}

/** Problemas de um campo, ligados a ele por `aria-describedby` (CMP-04.6, CMP-04.7). */
export function FieldIssues({ id, messages }: { id: string; messages: readonly string[] }) {
  if (messages.length === 0) return null;
  return (
    <ul id={id} className="space-y-1">
      {messages.map((message) => (
        <li key={message} className="flex gap-1.5 text-sm text-destructive">
          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          {message}
        </li>
      ))}
    </ul>
  );
}
