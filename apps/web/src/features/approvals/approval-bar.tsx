import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, History, Loader } from 'lucide-react';
import { toast } from 'sonner';
import {
  APPROVAL_ACTION_LABELS,
  APPROVAL_COMMENT_MAX,
  APPROVAL_MODE_LABELS,
  APPROVAL_STATUS_LABELS,
  APPROVAL_TEAM_ACTIONS,
  allowedApprovalActions,
  approvalActorFor,
  type ApprovalEvent,
  type ApprovalTeamAction,
  type PostDetail,
} from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { useCurrentLocation } from '@/features/location/location-context';
import { ApiError } from '@/lib/http';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { formatDateTimeIn } from '@/features/posts/calendar/calendar-format';
import { postErrorMessage } from '@/features/posts/post-errors';
import { postsKeys } from '@/features/posts/posts-api';
import { TextArea } from '@/features/posts/composer/fields';
import { CollabBadge, postCollaborators } from '@/features/posts/collab';
import { ApprovalBadge } from './approval-badge';
import { approvalsApi, approvalsKeys } from './approvals-api';

const TEAM: readonly string[] = APPROVAL_TEAM_ACTIONS;
const isTeamAction = (action: string): action is ApprovalTeamAction => TEAM.includes(action);

const SUCCESS: Readonly<Record<ApprovalTeamAction, string>> = {
  SUBMIT: 'Post enviado para aprovação.',
  APPROVE: 'Post aprovado.',
  REQUEST_CHANGES: 'Ajuste pedido.',
  SEND_TO_CLIENT: 'Post enviado ao cliente.',
};

/**
 * Faixa de aprovação do composer (APR-02.4): status, as ações que a pessoa pode fazer agora
 * (`approvalTransition` + permissão) e o histórico recolhível. "Pedir ajuste" exige comentário.
 * Sem aprovação na sub-conta e no post, não aparece (APR-01.2).
 */
export function ApprovalBar({ locationId, post }: { locationId: string; post: PostDetail }) {
  const location = useCurrentLocation();
  const can = useCan();
  const client = useQueryClient();
  const [asking, setAsking] = useState(false);
  const [comment, setComment] = useState('');
  const [commentError, setCommentError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const commentId = useId();

  const mode = post.approvalMode;
  const status = post.approvalStatus;
  const archived = location?.status === 'ARCHIVED';
  const actor = archived
    ? null
    : approvalActorFor({ canEdit: can('POSTS_EDIT'), canPublish: can('POSTS_PUBLISH') });
  const actions = actor ? allowedApprovalActions(mode, status, actor).filter(isTeamAction) : [];

  const act = useMutation({
    mutationFn: (input: { action: ApprovalTeamAction; comment?: string }) =>
      approvalsApi.act(locationId, post.id, { ...input, version: post.version }),
    onSuccess: async (saved, { action }) => {
      client.setQueryData(postsKeys.detail(locationId, post.id), saved);
      setAsking(false);
      setComment('');
      await Promise.all([
        client.invalidateQueries({ queryKey: postsKeys.all(locationId) }),
        client.invalidateQueries({ queryKey: approvalsKeys.events(locationId, post.id) }),
      ]);
      toast.success(SUCCESS[action]);
    },
    onError: (error) => {
      // O post mudou (outra pessoa salvou): traz a versão nova; a pessoa decide de novo.
      if (
        error instanceof ApiError &&
        (error.code === 'POST_VERSION_CONFLICT' || error.code === 'POST_CHANGED')
      ) {
        void client.invalidateQueries({ queryKey: postsKeys.detail(locationId, post.id) });
      }
    },
  });

  if (mode === 'NONE' && status === 'NONE') return null;

  const sendChanges = () => {
    const text = comment.trim();
    if (!text) {
      setCommentError('Escreva o que precisa mudar.');
      return;
    }
    setCommentError(null);
    act.mutate({ action: 'REQUEST_CHANGES', comment: text });
  };

  return (
    <section aria-labelledby="aprovacao-titulo" className="mt-6 space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="aprovacao-titulo" className="text-base font-semibold">
            Aprovação
          </h2>
          {status === 'NONE' ? (
            <span className="text-sm text-muted-foreground">{APPROVAL_STATUS_LABELS.NONE}</span>
          ) : (
            <ApprovalBadge status={status} />
          )}
          <span className="text-sm text-muted-foreground">Modo: {APPROVAL_MODE_LABELS[mode]}</span>
          {/* O aprovador vê que o post sai em colaboração (COL-04.1). */}
          <CollabBadge collaborators={postCollaborators(post.targets)} />
        </div>
        {actions.length > 0 && !asking && (
          <div className="flex flex-wrap gap-2">
            {actions.map((action) =>
              action === 'REQUEST_CHANGES' ? (
                <Button
                  key={action}
                  variant="outline"
                  disabled={act.isPending}
                  onClick={() => {
                    act.reset();
                    setAsking(true);
                  }}
                >
                  {APPROVAL_ACTION_LABELS[action]}
                </Button>
              ) : (
                <Button
                  key={action}
                  disabled={act.isPending}
                  aria-busy={act.isPending && act.variables?.action === action}
                  onClick={() => act.mutate({ action })}
                >
                  {act.isPending && act.variables?.action === action && (
                    <Loader aria-hidden className="animate-spin" />
                  )}
                  {APPROVAL_ACTION_LABELS[action]}
                </Button>
              ),
            )}
          </div>
        )}
      </div>

      {mode === 'NONE' && (
        <p className="text-sm text-muted-foreground">
          A sub-conta não exige mais aprovação. O status fica registrado como estava.
        </p>
      )}

      {asking && (
        <form
          noValidate
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            sendChanges();
          }}
        >
          <label htmlFor={commentId} className="block font-medium">
            O que precisa mudar?
          </label>
          <TextArea
            id={commentId}
            className="min-h-20"
            maxLength={APPROVAL_COMMENT_MAX}
            value={comment}
            aria-invalid={Boolean(commentError)}
            aria-describedby={commentError ? `${commentId}-erro` : undefined}
            onChange={(event) => setComment(event.target.value)}
          />
          {commentError && (
            <p id={`${commentId}-erro`} className="text-sm text-destructive">
              {commentError}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setAsking(false);
                setCommentError(null);
              }}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={act.isPending}>
              {act.isPending && <Loader aria-hidden className="animate-spin" />}
              Enviar pedido de ajuste
            </Button>
          </div>
        </form>
      )}

      <FormError>{act.isError && postErrorMessage(act.error)}</FormError>

      <div>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={historyOpen}
          aria-controls="aprovacao-historico"
          onClick={() => setHistoryOpen((open) => !open)}
        >
          <History aria-hidden />
          Histórico de aprovação
          <ChevronDown aria-hidden className={cn('transition-transform', historyOpen && 'rotate-180')} />
        </Button>
        {historyOpen && <ApprovalHistory locationId={locationId} postId={post.id} />}
      </div>
    </section>
  );
}

const actorName = (event: ApprovalEvent) =>
  event.actor.name ??
  (event.actor.kind === 'CLIENT' ? 'Cliente' : event.actor.kind === 'SYSTEM' ? 'Sistema' : 'Equipe');

/** Quem, quando, ação, comentário e versão do post de cada transição (APR-02.4, APR-06.4). */
function ApprovalHistory({ locationId, postId }: { locationId: string; postId: string }) {
  const location = useCurrentLocation();
  const timeZone = location?.timezone ?? 'America/Sao_Paulo';
  const query = useQuery({
    queryKey: approvalsKeys.events(locationId, postId),
    queryFn: ({ signal }) => approvalsApi.events(locationId, postId, signal),
  });

  return (
    <div id="aprovacao-historico" className="mt-2">
      {query.isPending ? (
        <p className="text-sm text-muted-foreground">Carregando o histórico…</p>
      ) : query.isError ? (
        <FormError>{postErrorMessage(query.error)}</FormError>
      ) : query.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma ação de aprovação ainda.</p>
      ) : (
        <ol aria-label="Histórico de aprovação" className="space-y-2">
          {query.data.map((event) => (
            <li key={event.id} className="rounded-md border p-2.5 text-sm">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{APPROVAL_ACTION_LABELS[event.action]}</span>
                <span className="text-muted-foreground">
                  {actorName(event)} · {formatDateTimeIn(event.createdAt, timeZone)} · versão{' '}
                  {event.postVersion}
                </span>
              </p>
              {event.comment && <p className="mt-1 break-words whitespace-pre-line">{event.comment}</p>}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
