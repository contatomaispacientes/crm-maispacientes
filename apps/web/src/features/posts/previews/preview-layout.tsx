import { useSyncExternalStore, type ReactNode } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

/** Largura a partir da qual o composer mostra formulário e prévia lado a lado (design, Composer). */
export const WIDE_QUERY = '(min-width: 1280px)';

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const list = window.matchMedia(query);
      list.addEventListener('change', onChange);
      return () => list.removeEventListener('change', onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

/**
 * Composer em duas colunas a partir de 1280 px; abaixo disso, "Editar" e "Prévia" viram abas.
 * As duas abas ficam montadas, então trocar de aba não perde o que foi digitado.
 */
export function PreviewLayout({ form, preview }: { form: ReactNode; preview: ReactNode }) {
  const wide = useMediaQuery(WIDE_QUERY);
  if (wide) {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,480px)] gap-8">
        <div className="min-w-0">{form}</div>
        <aside aria-label="Pré-visualização" className="sticky top-4 min-w-0 self-start">
          {preview}
        </aside>
      </div>
    );
  }
  return (
    <Tabs defaultValue="form">
      <TabsList aria-label="Composer">
        <TabsTrigger value="form">Editar</TabsTrigger>
        <TabsTrigger value="preview">Prévia</TabsTrigger>
      </TabsList>
      <TabsContent value="form" forceMount className="data-[state=inactive]:hidden">
        {form}
      </TabsContent>
      <TabsContent value="preview" forceMount className="data-[state=inactive]:hidden">
        {preview}
      </TabsContent>
    </Tabs>
  );
}
