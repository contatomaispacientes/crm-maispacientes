import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { AuthLayout } from '@/components/auth/auth-layout';
import { TotpCodeForm } from '@/components/auth/totp-code-form';
import { ErrorState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { logout, startSession, useSession } from '@/lib/auth';
import { authApi, ME_KEY } from '@/lib/auth-api';
import { hasCode } from '@/lib/auth-errors';
import { safeRedirect } from '@/lib/redirect';

/** QR code e primeiro código (FND-03.1). É a única tela da sessão de configuração (FND-03.3). */
export function TotpSetupPage() {
  const { scope } = useSession();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const forced = scope === 'totp_setup';

  // Cada chamada gera um segredo novo: uma só por visita, sem refazer sozinha.
  const setup = useQuery({
    queryKey: ['auth', 'totp-setup'],
    queryFn: () => authApi.setupTotp(),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
  });

  return (
    <AuthLayout
      title="Configurar verificação em duas etapas"
      description={
        forced
          ? 'O seu papel tem acesso a todos os clientes. Configure o segundo fator para continuar.'
          : 'Além da senha, o login passa a pedir um código do seu celular.'
      }
    >
      {setup.isPending ? (
        <LoadingState rows={3} label="Gerando o QR code…" />
      ) : hasCode(setup.error, 'TOTP_ALREADY_ENABLED') ? (
        <div className="space-y-4">
          <p>A verificação em duas etapas já está ativa nesta conta.</p>
          <Button asChild className="w-full" size="lg">
            <Link to="/conta">Ir para a minha conta</Link>
          </Button>
        </div>
      ) : setup.isError ? (
        <ErrorState error={setup.error} onRetry={() => void setup.refetch()} />
      ) : (
        <div className="space-y-5">
          <p>1. No app autenticador (Google Authenticator, 1Password, Authy), leia o QR code.</p>
          <img
            src={setup.data.qrDataUrl}
            alt="QR code para adicionar a conta no app autenticador"
            width={200}
            height={200}
            className="mx-auto rounded-md border bg-white p-1"
          />
          <details>
            <summary className="cursor-pointer text-primary">Não consigo ler o QR code</summary>
            <p className="mt-2">Digite esta chave no app:</p>
            <code className="mt-1 block rounded-md bg-secondary px-3 py-2 text-sm break-words select-all">
              {setup.data.secret.match(/.{1,4}/g)?.join(' ')}
            </code>
          </details>
          <p>2. Digite o código que o app mostrar.</p>
          <TotpCodeForm
            submit={authApi.confirmTotp}
            submitLabel="Ativar"
            onDone={(session) => {
              queryClient.removeQueries({ queryKey: ME_KEY });
              startSession(session.accessToken, session.user);
              toast.success('Verificação em duas etapas ativada.');
              void navigate(safeRedirect(params.get('redirect')), { replace: true });
            }}
          />
        </div>
      )}

      <div className="mt-4 text-center">
        {forced ? (
          <Button
            variant="ghost"
            onClick={() => void logout().finally(() => navigate('/login', { replace: true }))}
          >
            Sair
          </Button>
        ) : (
          <Link to="/conta" className="text-primary hover:underline">
            Voltar sem alterar
          </Link>
        )}
      </div>
    </AuthLayout>
  );
}
