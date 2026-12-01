import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { bootstrapSession } from '@/lib/auth';
import { createQueryClient } from '@/lib/query';
import { initSentry } from '@/lib/sentry';
import { Toaster } from '@/components/ui/sonner';
import { routes } from '@/router';
import './index.css';

const queryClient = createQueryClient();
const router = createBrowserRouter(routes);

// Sem esperar: o RequireAuth mostra o carregamento até a sessão voltar (ou não) pelo cookie.
void bootstrapSession();

void initSentry().then((rootOptions) => {
  createRoot(document.getElementById('root')!, rootOptions).render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
        <Toaster />
      </QueryClientProvider>
    </StrictMode>,
  );
});
