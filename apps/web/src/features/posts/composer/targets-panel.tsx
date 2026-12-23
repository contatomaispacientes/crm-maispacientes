import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader, Lock } from 'lucide-react';
import { toast } from 'sonner';
import {
  type CollabInvite,
  NATIVE_POST_REMOVE_CONFIRM,
  PLATFORM_LABELS,
  type PostCommentStatus,
  type PostDetail,
  type PostTargetStatus,
  type PostTargetView,
  type ResolveOverdueInput,
} from '@crmsociais/shared';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { isNativePost } from '@/features/history/native-post';
import { useCurrentLocation } from '@/features/location/location-context';
import { ReuseInQueueButton } from '@/features/queues/reuse-in-queue';
import { useCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { formatDateTimeIn } from '../calendar/calendar-format';
import { CollabInvites, targetCollaborators } from '../collab';
import { holdMessage, postErrorMessage } from '../post-errors';
import { STATUS_TONE_CLASS, TARGET_STATUS_LABEL, type StatusTone } from '../post-labels';
import { postsApi, postsKeys } from '../posts-api';
import { FORMAT_LABEL } from '../previews/parts';
import { reconnectPath } from './account-picker';
import { ScheduleDialog } from './schedule-dialog';
import { hasActiveSeries, SeriesEndAction } from './series-end';

/** Intervalo da consulta do post aberto (CMP-07.7: novo status em até 30 s). */
export const TARGETS_REFRESH_MS = 15_000;

const TONE: Readonly<Record<PostTargetStatus, StatusTone>> = {
  DRAFT: 'neutral',
  SCHEDULED: 'info',
  QUEUED: 'info',
  PUBLISHING: 'info',
  RETRYING: 'warning',
  PUBLISHED: 'success',
  FAILED: 'danger',
  ON_HOLD: 'warning',
  CANCELED: 'neutral',
};

/** Por que o destino ficou só para leitura (CMP-07.2). */
const LOCK_REASON: Partial<Readonly<Record<PostTargetStatus, string>>> = {
  QUEUED: 'Na fila para publicar: não pode mais ser editado.',
  PUBLISHING: 'Saindo para a rede agora: não pode mais ser editado.',
  RETRYING: 'O sistema está tentando publicar de novo: não pode ser editado.',
  PUBLISHED: 'Já publicado: não pode mais ser editado.',
  FAILED: 'A publicação terminou com falha: não pode ser editado.',
  CANCELED: 'Cancelado: este destino não sai mais.',
};

const COMMENT_LABEL: Readonly<Record<PostCommentStatus, string>> = {
  PENDING: 'Aguardando',
  SENDING: 'Enviando',
  RETRYING: 'Tentando de novo',
  PUBLISHED: 'Publicado',
  FAILED: 'Não saiu',
};

/** Status que mudam sozinhos: só eles justificam consultar de novo. */
const MOVING_TARGET: ReadonlySet<PostTargetStatus> = new Set([
  'SCHEDULED',
  'QUEUED',
  'PUBLISHING',
  'RETRYING',
  'ON_HOLD',
]);
const MOVING_COMMENT: ReadonlySet<PostCommentStatus> = new Set(['PENDING', 'SENDING', 'RETRYING']);
const IN_FLIGHT: ReadonlySet<PostTargetStatus> = new Set(['QUEUED', 'PUBLISHING', 'RETRYING']);
const DELETABLE: ReadonlySet<PostTargetStatus> = new Set(['DRAFT', 'PUBLISHED', 'FAILED', 'CANCELED']);

export function isMoving(post: PostDetail | undefined): boolean {
  return Boolean(
    post?.targets.some(
      (t) => MOVING_TARGET.has(t.status) || (t.comment && MOVING_COMMENT.has(t.comment.status)),
    ),
  );
}

type Confirm =
  { kind: 'cancel-post' } | { kind: 'delete-post' } | { kind: 'cancel-target'; target: PostTargetView };

/**
 * Destinos do post aberto, com as ações de cada estado (CMP-07, CMP-11.4, CMP-11.6). Consulta o
 * post a cada 15 s com a aba visível e ao voltar o foco, enquanto algum destino ainda pode mudar.
 */
export function TargetsPanel({
  locationId,
  postId,
  timeZone,
}: {
  locationId: string;
  postId: string;
  timeZone: string;
}) {
  const location = useCurrentLocation();
  const can = useCan();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [rescheduling, setRescheduling] = useState<PostTargetView | null>(null);

  const query = useQuery({
    queryKey: postsKeys.detail(locationId, postId),
    queryFn: ({ signal }) => postsApi.get(locationId, postId, signal),
    enabled: Boolean(locationId && postId),
    refetchInterval: (q) =>
      document.visibilityState === 'visible' && isMoving(q.state.data) ? TARGETS_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
  });

  const done = async (saved: PostDetail | void, message: string) => {
    if (saved) client.setQueryData(postsKeys.detail(locationId, postId), saved);
    await client.invalidateQueries({ queryKey: postsKeys.all(locationId) });
    toast.success(message);
  };

  const retry = useMutation({
    mutationFn: (targetId: string) => postsApi.retryTarget(locationId, postId, targetId),
    onSuccess: (saved) => done(saved, 'Nova tentativa agendada.'),
    onError: (error) => toast.error(postErrorMessage(error)),
  });
  const resolve = useMutation({
    mutationFn: ({ targetId, input }: { targetId: string; input: ResolveOverdueInput }) =>
      postsApi.resolveTarget(locationId, postId, targetId, input),
    onSuccess: (saved, { input }) => {
      setRescheduling(null);
      setConfirm(null);
      return done(
        saved,
        input.action === 'PUBLISH_NOW'
          ? 'O destino vai sair agora.'
          : input.action === 'RESCHEDULE'
            ? 'Destino reagendado.'
            : 'Destino cancelado.',
      );
    },
    onError: (error) => toast.error(postErrorMessage(error)),
  });
  const cancelPost = useMutation({
    mutationFn: () => postsApi.cancel(locationId, postId),
    onSuccess: (saved) => {
      setConfirm(null);
      return done(saved, 'Post cancelado.');
    },
    onError: (error) => toast.error(postErrorMessage(error)),
  });
  const removePost = useMutation({
    mutationFn: () => postsApi.remove(locationId, postId),
    onSuccess: async () => {
      setConfirm(null);
      client.removeQueries({ queryKey: postsKeys.detail(locationId, postId), exact: true });
      await client.invalidateQueries({ queryKey: postsKeys.all(locationId) });
      toast.success(isNativePost(query.data ?? {}) ? 'Post removido do CRM.' : 'Post apagado.');
      navigate(`/l/${locationId}/calendario`, { replace: true });
    },
    onError: (error) => toast.error(postErrorMessage(error)),
  });

  const post = query.data;
  if (!post) return null;

  const archived = location?.status === 'ARCHIVED';
  const canPublish = can('POSTS_PUBLISH') && !archived;
  const allDraft = post.targets.every((t) => t.status === 'DRAFT');
  const canCancelPost =
    canPublish &&
    !post.targets.some((t) => IN_FLIGHT.has(t.status)) &&
    post.targets.some((t) => t.status === 'SCHEDULED' || t.status === 'ON_HOLD');
  const canDelete =
    !archived &&
    post.targets.every((t) => DELETABLE.has(t.status)) &&
    (allDraft ? can('POSTS_EDIT') : can('POSTS_PUBLISH'));
  const canEndSeries = canPublish && hasActiveSeries(post);
  // Publicado direto na rede (HIS-02.8): "Remover do CRM" esconde, nunca apaga da rede.
  const native = isNativePost(post);
  // "Reaproveitar na fila" (FIL-02.2): o post já saiu em alguma rede; o nativo não é duplicado (HIS-02.7).
  const canReuse = canPublish && !native && post.targets.some((t) => t.status === 'PUBLISHED');
  const busy = retry.isPending || resolve.isPending || cancelPost.isPending || removePost.isPending;

  return (
    <section aria-labelledby="targets-panel-title" className="mt-6 space-y-3 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="targets-panel-title" className="text-base font-semibold">
          Destinos do post
        </h2>
        {(canCancelPost || canDelete || canEndSeries || canReuse) && (
          <div className="flex flex-wrap gap-2">
            {canReuse && <ReuseInQueueButton locationId={locationId} postId={post.id} disabled={busy} />}
            {canEndSeries && <SeriesEndAction locationId={locationId} post={post} disabled={busy} />}
            {canCancelPost && (
              <Button variant="outline" disabled={busy} onClick={() => setConfirm({ kind: 'cancel-post' })}>
                Cancelar post
              </Button>
            )}
            {canDelete && (
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => setConfirm({ kind: 'delete-post' })}
              >
                {native ? 'Remover do CRM' : 'Apagar'}
              </Button>
            )}
          </div>
        )}
      </div>

      <ul aria-label="Destinos" className="space-y-3">
        {post.targets.map((target) => (
          <TargetItem
            key={target.id}
            target={target}
            invites={(post.collabInvites ?? []).filter((invite) => invite.targetId === target.id)}
            locationId={locationId}
            timeZone={timeZone}
            canPublish={canPublish}
            busy={busy}
            onRetry={() => retry.mutate(target.id)}
            onPublishNow={() => resolve.mutate({ targetId: target.id, input: { action: 'PUBLISH_NOW' } })}
            onReschedule={() => setRescheduling(target)}
            onCancel={() => setConfirm({ kind: 'cancel-target', target })}
          />
        ))}
      </ul>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        {confirm && (
          <AlertDialogContent
            title={
              confirm.kind === 'delete-post'
                ? native
                  ? 'Remover este post do CRM?'
                  : 'Apagar este post?'
                : confirm.kind === 'cancel-post'
                  ? 'Cancelar este post?'
                  : `Cancelar o destino ${confirm.target.accountName}?`
            }
            description={
              confirm.kind === 'delete-post'
                ? native
                  ? `${NATIVE_POST_REMOVE_CONFIRM}.`
                  : 'O post some do calendário e das listas. Esta ação não pode ser desfeita.'
                : confirm.kind === 'cancel-post'
                  ? 'Os destinos agendados ou retidos não serão publicados.'
                  : 'Este destino não será publicado.'
            }
          >
            <DialogFooter>
              <AlertDialogCancel asChild>
                <Button variant="outline">Voltar</Button>
              </AlertDialogCancel>
              <Button
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  if (confirm.kind === 'delete-post') removePost.mutate();
                  else if (confirm.kind === 'cancel-post') cancelPost.mutate();
                  else resolve.mutate({ targetId: confirm.target.id, input: { action: 'CANCEL' } });
                }}
              >
                {busy && <Loader aria-hidden className="animate-spin" />}
                {confirm.kind === 'delete-post'
                  ? native
                    ? 'Remover do CRM'
                    : 'Apagar post'
                  : confirm.kind === 'cancel-post'
                    ? 'Cancelar post'
                    : 'Cancelar destino'}
              </Button>
            </DialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>

      {rescheduling && (
        <ScheduleDialog
          open
          onOpenChange={(open) => !open && setRescheduling(null)}
          title="Reagendar"
          description={`Novo horário para ${rescheduling.accountName} (${PLATFORM_LABELS[rescheduling.platform]}).`}
          locationId={locationId}
          timeZone={timeZone}
          initial={rescheduling.runAt}
          accountIds={[rescheduling.accountId]}
          accounts={[{ id: rescheduling.accountId, name: rescheduling.accountName }]}
          excludePostId={postId}
          pending={resolve.isPending}
          onConfirm={(at) =>
            resolve.mutate({ targetId: rescheduling.id, input: { action: 'RESCHEDULE', at } })
          }
        />
      )}
    </section>
  );
}

function TargetItem({
  target,
  invites,
  locationId,
  timeZone,
  canPublish,
  busy,
  onRetry,
  onPublishNow,
  onReschedule,
  onCancel,
}: {
  target: PostTargetView;
  /** Convites de colaboração lidos deste destino (COL-03.2). */
  invites: readonly CollabInvite[];
  locationId: string;
  timeZone: string;
  canPublish: boolean;
  busy: boolean;
  onRetry: () => void;
  onPublishNow: () => void;
  onReschedule: () => void;
  onCancel: () => void;
}) {
  const hold = target.status === 'ON_HOLD' ? target.holdReason : null;
  const reason = target.failureMessage ?? (hold ? holdMessage(hold) : null);
  const lock = LOCK_REASON[target.status];
  const when = target.publishedAt ?? target.runAt;
  const comment = target.comment;
  const collaborators = target.platform === 'INSTAGRAM' ? targetCollaborators(target) : [];
  return (
    <li
      aria-label={`${target.accountName} (${PLATFORM_LABELS[target.platform]})`}
      className="space-y-2 rounded-md border p-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium break-words">{target.accountName}</p>
          <p className="text-sm text-muted-foreground">
            {PLATFORM_LABELS[target.platform]} · {FORMAT_LABEL[target.format]}
          </p>
        </div>
        <span
          className={cn(
            'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium',
            STATUS_TONE_CLASS[TONE[target.status]],
          )}
        >
          {hold === 'APPROVAL_PENDING' ? 'Aguardando aprovação' : TARGET_STATUS_LABEL[target.status]}
        </span>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">{target.publishedAt ? 'Publicado em' : 'Horário'}</dt>
        <dd>{when ? formatDateTimeIn(when, timeZone) : 'Sem horário'}</dd>
        <dt className="text-muted-foreground">Tentativas</dt>
        <dd>{target.attempts}</dd>
        {reason && (
          <>
            <dt className="text-muted-foreground">Motivo</dt>
            <dd>{reason}</dd>
          </>
        )}
      </dl>

      {lock && (
        <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
          <Lock aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>Só leitura. {lock}</span>
        </p>
      )}

      {target.status === 'PUBLISHED' ? (
        <CollabInvites
          collaborators={collaborators}
          invites={invites}
          formatDate={(iso) => formatDateTimeIn(iso, timeZone)}
        />
      ) : (
        collaborators.length > 0 && (
          <p className="text-sm">
            <span className="text-muted-foreground">Colaboradores: </span>
            {collaborators.map((handle) => `@${handle}`).join(', ')}
          </p>
        )
      )}

      {comment && (
        <div className="rounded-md bg-secondary/50 p-2 text-sm" aria-label="Primeiro comentário">
          <p>
            <span className="text-muted-foreground">Primeiro comentário: </span>
            {COMMENT_LABEL[comment.status]}
          </p>
          {comment.status === 'FAILED' && comment.failureMessage && <p>{comment.failureMessage}</p>}
          {comment.permalink && (
            <a
              href={comment.permalink}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline"
            >
              Ver comentário na rede
              <ExternalLink aria-hidden className="size-3.5" />
            </a>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {target.permalink && (
          <Button asChild variant="outline" size="sm">
            <a href={target.permalink} target="_blank" rel="noopener noreferrer">
              Ver na rede
              <ExternalLink aria-hidden />
            </a>
          </Button>
        )}
        {canPublish && target.status === 'FAILED' && (
          <Button size="sm" disabled={busy} onClick={onRetry}>
            Tentar de novo
          </Button>
        )}
        {canPublish && (hold === 'ACCOUNT_NEEDS_REAUTH' || hold === 'ACCOUNT_DISCONNECTED') && (
          <Button asChild size="sm">
            <Link to={reconnectPath(locationId)}>Reconectar conta</Link>
          </Button>
        )}
        {canPublish && hold === 'OVERDUE' && (
          <>
            <Button size="sm" disabled={busy} onClick={onPublishNow}>
              Publicar agora
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={onReschedule}>
              Reagendar
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={onCancel}>
              Cancelar destino
            </Button>
          </>
        )}
      </div>
    </li>
  );
}
