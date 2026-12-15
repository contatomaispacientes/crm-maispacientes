import { useQuery, useQueryClient } from '@tanstack/react-query';
import { LogOut, ShieldCheck, ShieldOff } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import type { MeResponse } from '@crmsociais/shared';
import { TotpCodeForm } from '@/components/auth/totp-code-form';
import { TOTP_SETUP_PATH } from '@/components/guards';
import { PageHeader } from '@/components/page-header';
import { EmailPreferences } from '@/features/notifications/email-preferences';
import { QueryStates } from '@/components/states';
import { Button } from '@/components/ui/button';
import { logout } from '@/lib/auth';
import { authApi, ME_KEY } from '@/lib/auth-api';
import { AGENCY_ROLE_LABEL } from '@/lib/labels';
import { redirectQuery } from '@/lib/login-target';

export function AccountPage() {
  const me = useQuery({ queryKey: ME_KEY, queryFn: ({ signal }) => authApi.me(signal) });
  const navigate = useNavigate();

  return (
    <>
      <PageHeader title="Minha conta" />
      <div className="max-w-xl space-y-4">
        <QueryStates query={me} isEmpty={() => false} empty={null} loadingRows={3}>
          {(data) => (
            <>
              <Profile me={data} />
              <TwoFactor me={data} />
            </>
          )}
        </QueryStates>
        <EmailPreferences />
        <Button
          variant="outline"
          onClick={() => void logout().finally(() => navigate('/login', { replace: true }))}
        >
          <LogOut aria-hidden />
          Sair desta conta
        </Button>
      </div>
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border bg-card p-4 md:p-6">
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Profile({ me }: { me: MeResponse }) {
  const rows = [
    ['Nome', me.user.name],
    ['E-mail', me.user.email],
    ['Papel na agência', AGENCY_ROLE_LABEL[me.agencyRole]],
  ];
  return (
    <Section title="Dados">
      <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-y-3">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="mb-2 break-words sm:mb-0">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function TwoFactor({ me }: { me: MeResponse }) {
  const queryClient = useQueryClient();
  const Icon = me.totpEnabled ? ShieldCheck : ShieldOff;
  return (
    <Section title="Verificação em duas etapas">
      <p className="flex items-center gap-2 font-medium">
        <Icon aria-hidden className="size-4 text-muted-foreground" />
        {me.totpEnabled ? 'Ativa' : 'Desativada'}
      </p>
      {!me.totpEnabled ? (
        <>
          <p className="mt-1 text-muted-foreground">
            Ative para o login pedir também um código do seu celular.
          </p>
          <Button asChild className="mt-4">
            <Link to={TOTP_SETUP_PATH + redirectQuery('/conta')}>Ativar</Link>
          </Button>
        </>
      ) : me.totpRequired ? (
        <p className="mt-1 text-muted-foreground">
          Ela é obrigatória para o seu papel. Se você trocar de celular, peça a um dono da agência para
          redefinir.
        </p>
      ) : (
        <>
          <p className="mt-1 text-muted-foreground">Para desativar, digite um código do app autenticador.</p>
          <TotpCodeForm
            className="mt-4 max-w-xs"
            submit={authApi.disableTotp}
            submitLabel="Desativar"
            variant="outline"
            onDone={() => {
              toast.success('Verificação em duas etapas desativada.');
              void queryClient.invalidateQueries({ queryKey: ME_KEY });
            }}
          />
        </>
      )}
    </Section>
  );
}
