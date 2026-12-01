import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useForm, useWatch } from 'react-hook-form';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  type InviteInspectResponse,
  InviteTokenSchema,
  PASSWORD_MAX,
  PASSWORD_MIN,
  passwordProblemLabels,
  type PasswordProblem,
  validatePassword,
} from '@crmsociais/shared';
import { AuthLayout } from '@/components/auth/auth-layout';
import { Field, FormError, RevealButton, SubmitButton } from '@/components/auth/form-parts';
import { ErrorState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { logout, session } from '@/lib/auth';
import { authApi } from '@/lib/auth-api';
import { authErrorMessage, hasCode } from '@/lib/auth-errors';
import { ApiError } from '@/lib/http';

/**
 * Aceite do convite (FND-05.2). O token vem no fragmento (`#token=`), que o navegador não manda ao
 * servidor nem no Referer, e segue para a API só no corpo.
 */
export function InvitePage() {
  const { hash } = useLocation();
  const parsed = InviteTokenSchema.safeParse({ token: new URLSearchParams(hash.slice(1)).get('token') });
  if (!parsed.success) return <InvalidInvite />;
  return <Invite token={parsed.data.token} />;
}

function Invite({ token }: { token: string }) {
  const invite = useQuery({
    queryKey: ['invite', token],
    queryFn: () => authApi.inspectInvite(token),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  // O convite pode vencer ou ser reenviado entre abrir a tela e criar a senha.
  const [invalidated, setInvalidated] = useState(false);

  if (invalidated || hasCode(invite.error, 'INVITE_INVALID')) return <InvalidInvite />;

  return (
    <AuthLayout title="Aceitar convite" description="Crie a senha da sua conta na agência.">
      {invite.isPending ? (
        <LoadingState rows={2} label="Conferindo o convite…" />
      ) : invite.isError ? (
        <ErrorState error={invite.error} onRetry={() => void invite.refetch()} />
      ) : (
        <PasswordForm token={token} invitee={invite.data} onInvalid={() => setInvalidated(true)} />
      )}
    </AuthLayout>
  );
}

function PasswordForm({
  token,
  invitee,
  onInvalid,
}: {
  token: string;
  invitee: InviteInspectResponse;
  onInvalid: () => void;
}) {
  const navigate = useNavigate();
  const [showPassword, setShowPassword] = useState(false);
  const [problems, setProblems] = useState<PasswordProblem[]>([]);
  const form = useForm<{ password: string }>({ defaultValues: { password: '' } });
  const password = useWatch({ control: form.control, name: 'password' });

  const accept = useMutation({
    mutationFn: (value: string) => authApi.acceptInvite({ token, password: value }),
    onSuccess: async () => {
      // Outra conta aberta neste navegador sairia entrando no lugar de quem aceitou.
      if (session.getState().status === 'authenticated') await logout().catch(() => {});
      void navigate('/login', { replace: true, state: { notice: 'invite_accepted' } });
    },
    onError: (error) => {
      if (hasCode(error, 'INVITE_INVALID')) onInvalid();
      else if (error instanceof ApiError && error.code === 'PASSWORD_POLICY') {
        setProblems((error.details as { reasons?: PasswordProblem[] } | undefined)?.reasons ?? []);
      }
    },
  });

  const submit = form.handleSubmit(({ password: value }) => {
    // A mesma regra do shared que a API aplica (FND-05.10).
    const found = validatePassword(value, invitee.email);
    setProblems(found);
    accept.reset();
    if (found.length === 0) accept.mutate(value);
  });

  const message =
    problems.length > 0 ? (
      <ul>
        {problems.map((problem) => (
          <li key={problem}>{passwordProblemLabels[problem]}.</li>
        ))}
      </ul>
    ) : (
      accept.isError && authErrorMessage(accept.error)
    );

  return (
    <form noValidate className="space-y-4" onSubmit={submit}>
      <dl className="rounded-md bg-secondary px-3 py-2.5">
        <dt className="sr-only">Nome</dt>
        <dd className="font-semibold break-words">{invitee.name}</dd>
        <dt className="sr-only">E-mail</dt>
        <dd className="break-all text-muted-foreground">{invitee.email}</dd>
      </dl>
      {/* Ajuda o gerenciador de senhas a guardar a nova senha com o e-mail certo. */}
      <input type="email" autoComplete="username" value={invitee.email} readOnly hidden />
      <FormError>{message}</FormError>
      <Field
        label="Nova senha"
        type={showPassword ? 'text' : 'password'}
        autoComplete="new-password"
        autoFocus
        maxLength={PASSWORD_MAX}
        aria-invalid={problems.length > 0 || undefined}
        hint={
          password.length >= PASSWORD_MIN && validatePassword(password, invitee.email).length === 0
            ? 'A senha atende aos requisitos.'
            : `Pelo menos ${PASSWORD_MIN} caracteres, sem o seu e-mail.`
        }
        trailing={<RevealButton shown={showPassword} onToggle={() => setShowPassword((v) => !v)} />}
        {...form.register('password')}
      />
      <SubmitButton className="w-full" pending={accept.isPending}>
        Criar senha
      </SubmitButton>
    </form>
  );
}

/** Inexistente, vencido ou usado: a mesma tela (FND-05.3). */
function InvalidInvite() {
  return (
    <AuthLayout
      title="Convite inválido"
      description="O link está incompleto, venceu ou já foi usado. Peça um novo convite a quem cuida dos usuários na agência."
    >
      <Button asChild variant="outline" size="lg" className="w-full">
        <Link to="/login">Ir para o login</Link>
      </Button>
    </AuthLayout>
  );
}
