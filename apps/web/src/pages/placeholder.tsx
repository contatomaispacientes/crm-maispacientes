import { Construction } from 'lucide-react';
import { useDocumentTitle } from '@/lib/use-document-title';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/states';

/** Tela ainda não construída: as tarefas 18 a 20 da spec 00 substituem cada uma. */
export function PlaceholderPage({ title }: { title: string }) {
  return (
    <>
      <PageHeader title={title} />
      <div className="rounded-lg border bg-card">
        <EmptyState
          icon={<Construction aria-hidden className="size-6" />}
          title="Em construção"
          description="Esta tela ainda está sendo feita."
        />
      </div>
    </>
  );
}

/** Telas públicas (login, convite) ainda não construídas. */
export function PublicPlaceholderPage({ title }: { title: string }) {
  useDocumentTitle(title);
  return (
    <main className="grid min-h-dvh place-items-center bg-background px-4">
      <div className="w-full max-w-sm text-center">
        <h1 className="text-xl font-semibold">{title}</h1>
        <p className="mt-2 text-muted-foreground">Esta tela ainda está sendo feita.</p>
      </div>
    </main>
  );
}
