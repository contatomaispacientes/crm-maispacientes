import type { ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router';
import type { Permission } from '@crmsociais/shared';
import { useSession } from '@/lib/auth';
import { useCan } from '@/lib/permissions';
import { loginPath } from '@/lib/redirect';
import { Skeleton } from '@/components/ui/skeleton';
import { NotFound } from '@/components/not-found';

export const TOTP_SETUP_PATH = '/configurar-2fa';

/**
 * Exige sessão. Sem ela, vai ao login guardando a rota de destino (FND-11.4). Sessão de escopo
 * `totp_setup` só enxerga a tela de configurar as 2 etapas (FND-03.3).
 */
export function RequireAuth({ children }: { children?: ReactNode }) {
  const { status, scope } = useSession();
  const location = useLocation();

  if (status === 'loading') {
    return (
      <div className="grid min-h-dvh place-items-center" role="status" aria-live="polite">
        <div className="w-56 space-y-2.5">
          <Skeleton className="h-3.5 w-1/2" />
          <Skeleton className="h-3.5 w-full" />
          <span className="sr-only">Carregando a sessão…</span>
        </div>
      </div>
    );
  }

  if (status === 'anonymous') {
    return <Navigate to={loginPath(location.pathname + location.search)} replace />;
  }

  if (scope === 'totp_setup' && location.pathname !== TOTP_SETUP_PATH) {
    return <Navigate to={TOTP_SETUP_PATH} replace />;
  }

  return children ?? <Outlet />;
}

/** Tela que exige uma permissão: sem ela, o 404 da aplicação (FND-11.5). A API também recusa. */
export function RequirePermission({
  permission,
  children,
}: {
  permission: Permission;
  children?: ReactNode;
}) {
  const can = useCan();
  if (!can(permission)) return <NotFound />;
  return children ?? <Outlet />;
}

/** Mostra `children` só para quem tem a permissão (botões e itens de menu, FND-11.5). */
export function Can({ permission, children }: { permission: Permission; children: ReactNode }) {
  const can = useCan();
  return can(permission) ? children : null;
}
