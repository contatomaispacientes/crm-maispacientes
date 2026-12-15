import { Toaster as Sonner, type ToasterProps } from 'sonner';

/**
 * Toasts no canto inferior direito: no superior ficavam sobre "Importar CSV" e a troca de
 * visão do calendário e bloqueavam os cliques. O app não tem barra fixa embaixo (a de ações
 * em massa fica no topo da Lista).
 */
export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      theme="light"
      position="bottom-right"
      closeButton
      containerAriaLabel="Notificações"
      toastOptions={{
        classNames: {
          toast:
            'rounded-lg border bg-popover text-popover-foreground shadow-[0_6px_24px_oklch(0.2_0.03_265/0.18)]',
          description: 'text-muted-foreground',
        },
      }}
      {...props}
    />
  );
}
