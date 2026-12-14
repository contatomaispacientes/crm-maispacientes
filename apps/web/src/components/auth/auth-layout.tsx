import type { ReactNode } from 'react';
import { APP_NAME, useDocumentTitle } from '@/lib/use-document-title';

/**
 * Telas sem menu (login, convite, 2 etapas). A faixa em tinta é a mesma do trilho; aqui ela só
 * leva o nome do produto, porque nenhum cliente está aberto.
 */
export function AuthLayout({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
}) {
  useDocumentTitle(title);
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex h-14 shrink-0 items-center bg-sidebar px-4 text-sidebar-foreground md:px-8">
        <span className="text-[0.9375rem] font-semibold">{APP_NAME}</span>
      </header>
      <main className="flex flex-1 justify-center px-4 py-8 sm:items-center">
        <div className="h-fit w-full max-w-sm sm:rounded-lg sm:border sm:bg-card sm:p-8">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {description && <p className="mt-1 text-muted-foreground">{description}</p>}
          {children && <div className="mt-6">{children}</div>}
        </div>
      </main>
      {footer && <footer className="px-4 pb-6">{footer}</footer>}
    </div>
  );
}
