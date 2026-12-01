import { type ComponentProps, type ReactNode, useId } from 'react';
import { CircleAlert, Eye, EyeOff, Info, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

type FieldProps = ComponentProps<'input'> & {
  label: string;
  error?: string;
  hint?: ReactNode;
  /** Controle dentro do campo, à direita (mostrar senha). */
  trailing?: ReactNode;
};

/** Campo com rótulo, dica e erro ligados ao input por `aria-describedby`. */
export function Field({ label, error, hint, trailing, className, id, ...props }: FieldProps) {
  const generated = useId();
  const inputId = id ?? generated;
  const describedBy = [hint && `${inputId}-dica`, error && `${inputId}-erro`].filter(Boolean).join(' ');
  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="block font-medium">
        {label}
      </label>
      <div className="relative">
        <Input
          id={inputId}
          aria-describedby={describedBy || undefined}
          // 40 px: alvo de toque confortável nas telas de entrada.
          className={`h-10 ${trailing ? 'pr-11' : ''} ${className ?? ''}`}
          {...props}
          aria-invalid={error ? true : props['aria-invalid']}
        />
        {trailing && <div className="absolute inset-y-0 right-0.5 flex items-center">{trailing}</div>}
      </div>
      {hint && (
        <p id={`${inputId}-dica`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${inputId}-erro`} className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** Campo do código do app autenticador. Os apps mostram "123 456": o espaço é aceito. */
export function CodeField(props: Omit<FieldProps, 'label'>) {
  return (
    <Field
      label="Código de 6 números"
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={7}
      spellCheck={false}
      className="tabular text-base tracking-[0.3em]"
      {...props}
    />
  );
}

export const CODE_ERROR = 'Digite os 6 números do código.';
export const stripSpaces = (value: string) => value.replace(/\s/g, '');

export function RevealButton({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  const Icon = shown ? EyeOff : Eye;
  return (
    <Button type="button" variant="ghost" size="icon" aria-pressed={shown} onClick={onToggle}>
      <Icon aria-hidden />
      <span className="sr-only">Mostrar o que foi digitado</span>
    </Button>
  );
}

export function FormError({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <div role="alert" className="flex gap-2 rounded-md border border-destructive/40 px-3 py-2.5">
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex gap-2 rounded-md bg-secondary px-3 py-2.5">
      <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <p className="min-w-0">{children}</p>
    </div>
  );
}

export function SubmitButton({
  pending,
  children,
  ...props
}: ComponentProps<typeof Button> & { pending: boolean }) {
  return (
    <Button type="submit" size="lg" {...props} disabled={pending || props.disabled} aria-busy={pending}>
      {pending && <LoaderCircle aria-hidden className="animate-spin" />}
      {children}
    </Button>
  );
}
