import type { ReactNode } from 'react';
import { CircleAlert, Inbox, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiError } from '@/lib/http';

/**
 * Estados de toda tela de lista (FND-11.6): vazio com o que fazer, carregando com o formato da
 * lista e erro com "Tentar de novo".
 */
export function EmptyState({
  title,
  description,
  action,
  icon = <Inbox aria-hidden className="size-6" />,
  headingLevel: Heading = 'h2',
}: {
  /** `h1` quando o estado é a página inteira. */
  headingLevel?: 'h1' | 'h2';
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="grid size-12 place-items-center rounded-full bg-secondary text-muted-foreground">
        {icon}
      </div>
      <Heading className="mt-4 text-base font-semibold">{title}</Heading>
      {description && <p className="mt-1 max-w-sm text-muted-foreground">{description}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function LoadingState({ rows = 5, label = 'Carregando…' }: { rows?: number; label?: string }) {
  return (
    <div className="divide-y" role="status" aria-live="polite">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 py-3">
          <Skeleton className="size-8 shrink-0 rounded-md" />
          <div className="flex-1 space-y-1.5">
            <Skeleton className="h-3.5" style={{ width: `${55 - ((i * 13) % 25)}%` }} />
            <Skeleton className="h-3 w-24" />
          </div>
        </div>
      ))}
      <span className="sr-only">{label}</span>
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message =
    error instanceof ApiError
      ? error.message
      : 'Não foi possível carregar. Verifique a conexão e tente de novo.';
  return (
    <div role="alert" className="flex flex-col items-center px-6 py-14 text-center">
      <div className="grid size-12 place-items-center rounded-full bg-[oklch(0.95_0.03_25)] text-destructive">
        <CircleAlert aria-hidden className="size-6" />
      </div>
      <h2 className="mt-4 text-base font-semibold">Não deu para carregar</h2>
      <p className="mt-1 max-w-sm text-muted-foreground">{message}</p>
      {onRetry && (
        <Button variant="outline" size="sm" className="mt-5" onClick={onRetry}>
          <RotateCw aria-hidden />
          Tentar de novo
        </Button>
      )}
    </div>
  );
}

/**
 * Uma consulta de lista nos três estados. `isEmpty` decide quando mostrar o vazio; o resto
 * renderiza `children` com os dados.
 */
export function QueryStates<T>({
  query,
  isEmpty,
  empty,
  loadingRows,
  children,
}: {
  query: {
    data: T | undefined;
    isPending: boolean;
    isError: boolean;
    error: unknown;
    refetch: () => unknown;
  };
  isEmpty: (data: T) => boolean;
  empty: ReactNode;
  loadingRows?: number;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) return <LoadingState rows={loadingRows} />;
  if (query.isError || query.data === undefined)
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (isEmpty(query.data)) return <>{empty}</>;
  return <>{children(query.data)}</>;
}
