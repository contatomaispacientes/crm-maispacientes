import { useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { LoadingState } from '@/components/states';
import {
  NO_RETURN_MESSAGE,
  OAUTH_RETURN_KEY,
  parseReturn,
  readOAuthReturn,
  type ConnectionNotice,
} from './oauth-return';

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
    const target = readOAuthReturn();
    sessionStorage.removeItem(OAUTH_RETURN_KEY);

    if (!target) {
      toast.error(outcome.kind === 'error' ? outcome.notice.message : NO_RETURN_MESSAGE);
      navigate('/', { replace: true });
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
