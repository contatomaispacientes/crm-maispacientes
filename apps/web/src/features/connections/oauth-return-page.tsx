import { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { LoadingState } from '@/components/states';
import {
  GENERIC_RETURN_ERROR,
  NO_RETURN_MESSAGE,
  OAUTH_RETURN_KEY,
  parseReturn,
  readOAuthReturn,
  type ConnectionNotice,
} from './oauth-return';
import { readInviteToken } from './public-invite-api';

/**
 * `/conexao/retorno` (design, Front): a rede devolve a pessoa aqui. Lê a query do callback e o
 * retorno guardado nesta aba e leva à seleção ou à tela de contas com o aviso. Sem retorno
 * guardado, vai para `/` com a mensagem.
 */
export function OAuthReturnPage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const done = useRef(false);

  useEffect(() => {
    // O StrictMode roda o efeito duas vezes; o retorno só é consumido uma.
    if (done.current) return;
    done.current = true;

    const outcome = parseReturn(params);
    // Sem o retorno guardado, um convite ainda aberto nesta aba indica que quem volta é o cliente:
    // ele não deve cair no login nem ler texto da equipe.
    const target = readOAuthReturn() ?? (readInviteToken() ? ({ kind: 'invite' } as const) : null);
    sessionStorage.removeItem(OAUTH_RETURN_KEY);

    if (!target) {
      toast.error(outcome.kind === 'error' ? outcome.notice.message : NO_RETURN_MESSAGE);
      navigate('/', { replace: true });
      return;
    }

    if (target.kind === 'invite') {
      // Cliente pelo convite (CON-10.2): a seleção e os avisos ficam na página pública.
      if (outcome.kind === 'grant') {
        navigate(`/conectar/selecionar/${outcome.grantId}`, { replace: true });
        return;
      }
      const notice: ConnectionNotice =
        outcome.kind === 'error' ? outcome.notice : { tone: 'error', message: GENERIC_RETURN_ERROR };
      navigate('/conectar', { replace: true, state: { connectionNotice: notice } });
      return;
    }

    const accounts = `/l/${target.locationId}/contas`;
    if (outcome.kind === 'grant') {
      navigate(`${accounts}/selecionar/${outcome.grantId}`, { replace: true });
      return;
    }
    const notice: ConnectionNotice =
      outcome.kind === 'reconnected'
        ? { tone: 'success', message: 'Conta reconectada. O acesso foi renovado.' }
        : outcome.kind === 'error'
          ? outcome.notice
          : { tone: 'error', message: NO_RETURN_MESSAGE };
    navigate(accounts, { replace: true, state: { connectionNotice: notice } });
  }, [params, navigate]);

  return (
    <main className="mx-auto max-w-md p-6">
      <h1 className="sr-only">Concluindo a conexão</h1>
      <LoadingState rows={2} label="Concluindo a conexão…" />
    </main>
  );
}
