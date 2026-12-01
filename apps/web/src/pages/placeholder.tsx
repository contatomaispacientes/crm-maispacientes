import { Construction } from 'lucide-react';
import { PageHeader } from '@/components/page-header';
import { EmptyState } from '@/components/states';

/** Tela ainda não construída: as tarefas 19 e 20 da spec 00 substituem cada uma. */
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
