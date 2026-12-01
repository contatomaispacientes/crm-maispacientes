import { Toaster as Sonner, type ToasterProps } from 'sonner';

export function Toaster(props: ToasterProps) {
  return (
    <Sonner
      theme="light"
      position="top-right"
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
