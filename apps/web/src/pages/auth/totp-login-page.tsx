import { standardSchemaResolver } from '@hookform/resolvers/standard-schema';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { type TotpCodeInput, TotpCodeSchema } from '@crmsociais/shared';
import { AuthLayout } from '@/components/auth/auth-layout';
import { CODE_ERROR, CodeField, FormError, stripSpaces, SubmitButton } from '@/components/auth/form-parts';
import { startSession, useSession } from '@/lib/auth';
import { authApi } from '@/lib/auth-api';
import { authErrorMessage, hasCode } from '@/lib/auth-errors';
import { afterLoginPath, redirectQuery } from '@/lib/login-target';
import { safeRedirect } from '@/lib/redirect';

export function TotpLoginPage() {
  const { status, scope } = useSession();
  const [params] = useSearchParams();
  const redirect = params.get('redirect');
  const challengeToken = (useLocation().state as { challengeToken?: string } | null)?.challengeToken;
  const navigate = useNavigate();
  const passwordStep = `/login${redirectQuery(safeRedirect(redirect))}`;

  const form = useForm<TotpCodeInput>({
    resolver: standardSchemaResolver(TotpCodeSchema),
    defaultValues: { code: '' },
  });
  const verify = useMutation({
    mutationFn: ({ code }: TotpCodeInput) => authApi.loginTotp({ challengeToken: challengeToken!, code }),
    onSuccess: (result) => startSession(result.accessToken, result.user),
    onError: (error) => {
      // UNAUTHORIZED aqui é o desafio vencido ou já usado: só a senha gera outro.
      if (hasCode(error, 'UNAUTHORIZED')) {
        void navigate(passwordStep, { replace: true, state: { notice: 'challenge_expired' } });
      } else {
        form.resetField('code');
        form.setFocus('code');
      }
    },
  });

  if (status === 'authenticated') return <Navigate to={afterLoginPath(redirect, scope)} replace />;
  // Recarregar a página ou abrir o endereço direto perde o desafio.
  if (!challengeToken) return <Navigate to={passwordStep} replace />;

  return (
    <AuthLayout
      title="Código de verificação"
      description="Abra o app autenticador e digite o código da conta Mais Pacientes."
    >
      <form noValidate className="space-y-4" onSubmit={form.handleSubmit((data) => verify.mutate(data))}>
        <FormError>{verify.isError && authErrorMessage(verify.error)}</FormError>
        <CodeField
          autoFocus
          error={form.formState.errors.code && CODE_ERROR}
          {...form.register('code', { setValueAs: stripSpaces })}
        />
        <SubmitButton className="w-full" pending={verify.isPending}>
          Confirmar
        </SubmitButton>
        <p className="text-center">
          <Link to={passwordStep} replace className="text-primary hover:underline">
            Voltar para a senha
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
