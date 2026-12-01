import type { ReactNode } from 'react';
import { useCurrentLocation } from '@/features/location/location-context';
import { useDocumentTitle } from '@/lib/use-document-title';

/** Título da tela à esquerda e a ação primária à direita (direction contract, FIRST VIEWPORT). */
export function PageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  useDocumentTitle(title, useCurrentLocation()?.name);
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight md:text-2xl">{title}</h1>
        {description && <p className="mt-1 text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
