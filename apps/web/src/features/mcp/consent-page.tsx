import { useMutation, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { Check, X } from 'lucide-react';
import {
  MCP_CONSENT_CAN,
  MCP_CONSENT_CANNOT,
  MCP_MEMBER_FORBIDDEN_MESSAGE,
  type McpAuthDecisionResponse,
} from '@crmsociais/shared';
import { AuthLayout } from '@/components/auth/auth-layout';
import { FormError, Notice } from '@/components/auth/form-parts';
import { ErrorState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth';
import { hasCode } from '@/lib/auth-errors';
import { goToExternal } from '@/lib/external-navigation';
import { ApiError } from '@/lib/http';
import { isSafeRedirectUrl, MCP_OWNER_OR_ADMIN_REQUIRED, mcpApi, mcpKeys } from './mcp-api';

const TITLE = 'Conectar o Claude';
const EXPIRED_MESSAGE =
  'Este pedido de conexão venceu ou já foi usado. Volte ao Claude e clique em "Conectar" de novo.';

/**
 * Tela de consentimento do conector MCP (MCP-01.3, seção 3.6). Exige sessão (o `RequireAuth` leva
 * ao login e volta para esta URL). Só OWNER e ADMIN autorizam; a API confere de novo.
 */
export function McpConsentPage() {
  const [params] = useSearchParams();
  const requestId = params.get('pedido') ?? '';
  const { user } = useSession();
  const isMember = user?.agencyRole === 'MEMBER';

  const request = useQuery({
    queryKey: mcpKeys.request(requestId),
    queryFn: ({ signal }) => mcpApi.request(requestId, signal),
    enabled: requestId !== '',
    retry: false,
    staleTime: Infinity,
  });

  const follow = (response: McpAuthDecisionResponse) => {
    if (isSafeRedirectUrl(response.redirectUrl)) goToExternal(response.redirectUrl);
  };
  const approve = useMutation({ mutationFn: () => mcpApi.approve(requestId), onSuccess: follow });
  const deny = useMutation({ mutationFn: () => mcpApi.deny(requestId), onSuccess: follow });

  const pending = approve.isPending || deny.isPending || approve.isSuccess || deny.isSuccess;
  const decisionError = approve.error ?? deny.error;
  const forbidden =
    isMember ||
    hasCode(request.error, MCP_OWNER_OR_ADMIN_REQUIRED) ||
    hasCode(decisionError, MCP_OWNER_OR_ADMIN_REQUIRED) ||
    request.data?.canAuthorize === false;
  const expired =
    requestId === '' ||
    (request.error instanceof ApiError && request.error.status === 404) ||
    (decisionError instanceof ApiError && decisionError.status === 404);

  if (expired) {
    return (
      <AuthLayout title="Pedido vencido">
        <Notice>{EXPIRED_MESSAGE}</Notice>
      </AuthLayout>
    );
  }

  if (forbidden) {
    return (
      <AuthLayout title={TITLE}>
        <Notice>{MCP_MEMBER_FORBIDDEN_MESSAGE}.</Notice>
      </AuthLayout>
    );
  }

  if (request.isPending) {
    return (
      <AuthLayout title={TITLE}>
        <LoadingState rows={3} label="Carregando o pedido…" />
      </AuthLayout>
    );
  }

  if (request.isError) {
    return (
      <AuthLayout title={TITLE}>
        <ErrorState error={request.error} onRetry={() => void request.refetch()} />
      </AuthLayout>
    );
  }

  const view = request.data;
  return (
    <AuthLayout
      title={TITLE}
      description={
        <>
          <strong className="font-semibold text-foreground">{view.clientName}</strong> quer acessar o CRM
          Sociais da agência, em todas as sub-contas.
        </>
      }
    >
      <div className="space-y-5">
        {view.redirectHost && (
          <p className="text-sm text-muted-foreground">
            Depois de autorizar, você volta para{' '}
            <strong className="text-foreground">{view.redirectHost}</strong>.
          </p>
        )}
        <section aria-labelledby="mcp-pode">
          <h2 id="mcp-pode" className="font-semibold">
            O Claude vai poder
          </h2>
          <ul className="mt-2 space-y-1.5">
            {MCP_CONSENT_CAN.map((item) => (
              <li key={item} className="flex gap-2">
                <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="mcp-nao-pode">
          <h2 id="mcp-nao-pode" className="font-semibold">
            O Claude não vai poder
          </h2>
          <ul className="mt-2 space-y-1.5">
            {MCP_CONSENT_CANNOT.map((item) => (
              <li key={item} className="flex gap-2">
                <X aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>
        {view.user?.name && (
          <p className="text-sm text-muted-foreground">
            A conexão fica no nome de {view.user.name} e vale até alguém revogar em Agência → Integrações.
          </p>
        )}
        <FormError>{decisionError instanceof Error ? decisionError.message : null}</FormError>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="outline" size="lg" disabled={pending} onClick={() => deny.mutate()}>
            Cancelar
          </Button>
          <Button size="lg" disabled={pending} aria-busy={approve.isPending} onClick={() => approve.mutate()}>
            Autorizar
          </Button>
        </div>
      </div>
    </AuthLayout>
  );
}
