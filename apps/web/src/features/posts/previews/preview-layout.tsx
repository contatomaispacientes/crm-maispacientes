import type { ReactNode } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useMediaQuery } from '@/lib/use-media-query';
import { cn } from '@/lib/utils';

/** Largura a partir da qual o composer mostra formulário e prévia lado a lado (design, Composer). */
export const WIDE_QUERY = '(min-width: 1280px)';

/**
 * Composer em duas colunas a partir de 1280 px; abaixo disso, "Editar" e "Prévia" viram abas.
 * A árvore é a mesma nas duas larguras (só mudam classes e papéis ARIA): cruzar 1280 px não
 * desmonta o formulário nem o que estiver aberto nele, como o modal de agendar (LOP-02.1).
 * As duas abas ficam montadas, então trocar de aba não perde o que foi digitado.
 */
export function PreviewLayout({ form, preview }: { form: ReactNode; preview: ReactNode }) {
  const wide = useMediaQuery(WIDE_QUERY);
  // Em duas colunas os painéis deixam de ser abas: sem role tabpanel, sem foco próprio, sempre visíveis.
  const sideBySide = wide ? { role: undefined, 'aria-labelledby': undefined, tabIndex: undefined } : {};
  return (
    <Tabs defaultValue="form" className={cn(wide && 'grid grid-cols-[minmax(0,1fr)_minmax(0,480px)] gap-8')}>
      {wide ? null : (
        <TabsList aria-label="Composer">
          <TabsTrigger value="form">Editar</TabsTrigger>
          <TabsTrigger value="preview">Prévia</TabsTrigger>
        </TabsList>
      )}
      <TabsContent
        value="form"
        forceMount
        {...sideBySide}
        className={cn(wide ? 'min-w-0 pt-0' : 'data-[state=inactive]:hidden')}
      >
        {form}
      </TabsContent>
      <TabsContent
        value="preview"
        forceMount
        {...sideBySide}
        {...(wide ? { role: 'complementary', 'aria-label': 'Pré-visualização' } : {})}
        className={cn(wide ? 'sticky top-4 min-w-0 self-start pt-0' : 'data-[state=inactive]:hidden')}
      >
        {preview}
      </TabsContent>
    </Tabs>
  );
}
