import { useEffect } from 'react';

export const APP_NAME = 'Mais Pacientes';

/**
 * Título da aba: "Mídia · Clínica Alfa · Mais Pacientes". Com várias abas de clientes abertas,
 * cada uma se identifica. Ao sair da tela volta ao nome do app, sem herdar o cliente anterior.
 */
export function useDocumentTitle(...parts: (string | null | undefined)[]) {
  const title = [...parts, APP_NAME].filter(Boolean).join(' · ');
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = APP_NAME;
    };
  }, [title]);
}
