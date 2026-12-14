import { useState } from 'react';
import { standardSchemaResolver } from '@hookform/resolvers/standard-schema';
import { useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { type LoginInput, LoginSchema } from '@crmsociais/shared';
import { AuthLayout } from '@/components/auth/auth-layout';
import { LegalLinks } from '@/features/legal/legal-layout';
import { Field, FormError, Notice, RevealButton, SubmitButton } from '@/components/auth/form-parts';
import { startSession, useSession } from '@/lib/auth';
import { authApi } from '@/lib/auth-api';
import { authErrorMessage } from '@/lib/auth-errors';
import { afterLoginPath, redirectQuery } from '@/lib/login-target';
import { safeRedirect } from '@/lib/redirect';

export type LoginNotice = 'invite_accepted' | 'challenge_expired';

const NOTICES: Record<LoginNotice, string> = {
  invite_accepted: 'Senha criada. Entre com o seu e-mail e a nova senha.',
  challenge_expired: 'O prazo para digitar o código acabou. Entre de novo.',
};

export function LoginPage() {
  const { status, scope, expired } = useSession();
  const [params] = useSearchParams();
  const redirect = params.get('redirect');
  const navigate = useNavigate();
  const notice = (useLocation().state as { notice?: LoginNotice } | null)?.notice;
  const [showPassword, setShowPassword] = useState(false);

  const form = useForm<LoginInput>({
    resolver: standardSchemaResolver(LoginSchema),
    defaultValues: { email: '', password: '' },
  });
  const login = useMutation({
    mutationFn: authApi.login,
    onSuccess: (result) => {
      if (!('step' in result)) startSession(result.accessToken, result.user);
      else if (result.step === 'TOTP') {
        // O desafio vai no estado do histórico, nunca na URL.
        void navigate(`/login/2fa${redirectQuery(safeRedirect(redirect))}`, {
          state: { challengeToken: result.challengeToken },
        });
      } else {
        startSession(result.accessToken, result.user, 'totp_setup');
      }
    },
  });

  if (status === 'authenticated') return <Navigate to={afterLoginPath(redirect, scope)} replace />;

  const { errors } = form.formState;
  return (
    <AuthLayout
      title="Entrar"
      description="Use o e-mail e a senha da sua conta na agência."
      footer={<LegalLinks />}
    >
      <form noValidate className="space-y-4" onSubmit={form.handleSubmit((data) => login.mutate(data))}>
        {notice ? (
          <Notice>{NOTICES[notice]}</Notice>
        ) : (
          expired && <Notice>A sua sessão terminou. Entre de novo para continuar.</Notice>
        )}
        <FormError>{login.isError && authErrorMessage(login.error)}</FormError>
        <Field
          label="E-mail"
          type="email"
          autoComplete="username"
          autoFocus
          error={errors.email && 'Informe um e-mail válido.'}
          {...form.register('email')}
        />
        <Field
          label="Senha"
          type={showPassword ? 'text' : 'password'}
          autoComplete="current-password"
          error={errors.password && 'Informe a senha.'}
          trailing={<RevealButton shown={showPassword} onToggle={() => setShowPassword((v) => !v)} />}
          {...form.register('password')}
        />
        <SubmitButton className="w-full" pending={login.isPending} disabled={status === 'loading'}>
          Entrar
        </SubmitButton>
      </form>
    </AuthLayout>
  );
}
