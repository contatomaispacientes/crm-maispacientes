import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, CircleCheck, Loader, MessageSquareWarning } from 'lucide-react';
import {
  APPROVAL_COMMENT_MAX,
  APPROVAL_LINK_INVALID_MESSAGE,
  PLATFORM_LABELS,
  localDate,
  type ApprovalDecision,
  type ApprovalInspectResponse,
  type ApprovalPostView,
} from '@crmsociais/shared';
import { FormError } from '@/components/auth/form-parts';
import { ErrorState, LoadingState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PostPreviews, type PreviewMedia, type PreviewTarget } from '@/features/posts/previews';
import { CollabBadge, postCollaborators } from '@/features/posts/collab';
import { TextArea } from '@/features/posts/composer/fields';
import { ApiError } from '@/lib/http';
import { APP_NAME, useDocumentTitle } from '@/lib/use-document-title';
import { cn } from '@/lib/utils';
import { forgetApprovalToken, publicApprovalApi, takeApprovalToken } from './public-approval-api';

/** Mensagem única para inexistente, vencido ou revogado (APR-03.7). */
export const INVALID_APPROVAL_LINK_MESSAGE = APPROVAL_LINK_INVALID_MESSAGE;
/** Aviso quando a equipe mudou o post depois que a página abriu (APR-03.6). */
export const POST_CHANGED_MESSAGE = 'Este post mudou. Veja a versão nova.';
const COMMENT_MAX = APPROVAL_COMMENT_MAX;

type Status = ApprovalPostView['status'];
type Decision = ApprovalDecision;

/** Rótulos para o cliente: sem termos internos (etapa interna, sub-conta). */
const CLIENT_STATUS: Partial<Record<Status, { label: string; tone: 'neutral' | 'success' | 'warning' }>> = {
  PENDING_CLIENT: { label: 'Aguardando sua aprovação', tone: 'warning' },
  APPROVED: { label: 'Aprovado', tone: 'success' },
  CHANGES_REQUESTED: { label: 'Ajuste pedido', tone: 'neutral' },
};

const PUBLIC_ERRORS: Record<string, string> = {
  RATE_LIMITED: 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.',
  APPROVAL_COMMENT_REQUIRED: 'Escreva o que precisa mudar.',
  APPROVAL_INVALID_TRANSITION: 'Este post não está mais aguardando a sua aprovação.',
  POST_NOT_FOUND: 'Este post não está mais neste link.',
  SERVICE_UNAVAILABLE: 'O serviço está indisponível agora. Tente de novo em instantes.',
};

const hasCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code;

function publicErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return 'Não foi possível falar com o servidor. Verifique a conexão e tente de novo.';
  }
  return PUBLIC_ERRORS[error.code] ?? 'Algo deu errado. Tente de novo em instantes.';
}

// Datas `YYYY-MM-DD` já são dias locais da sub-conta: formatadas em UTC para não deslocar o dia.
const dayFormat = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'UTC',
});
const longDate = new Intl.DateTimeFormat('pt-BR', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const fromIsoDate = (date: string) => new Date(`${date}T12:00:00Z`);

export function formatPeriod(fromDate: string, toDate: string): string {
  if (fromDate === toDate) return longDate.format(fromIsoDate(fromDate));
  return `${longDate.format(fromIsoDate(fromDate))} a ${longDate.format(fromIsoDate(toDate))}`;
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Layout próprio, sem menu nem sessão, utilizável a 375 px (APR-03.9). */
function ApprovalLayout({
  title,
  description,
  agencyName,
  children,
}: {
  title: string;
  description?: ReactNode;
  agencyName?: string;
  children?: ReactNode;
}) {
  useDocumentTitle(title);
  return (
    <div className="flex min-h-dvh flex-col" data-testid="approval-layout">
      <header className="flex h-14 shrink-0 items-center bg-sidebar px-4 text-sidebar-foreground md:px-8">
        <span className="truncate text-[0.9375rem] font-semibold">{agencyName ?? APP_NAME}</span>
      </header>
      <main className="flex min-w-0 flex-1 justify-center px-4 py-6 sm:py-10">
        <div className="h-fit w-full max-w-2xl min-w-0">
          <h1 className="text-xl font-semibold tracking-tight text-balance">{title}</h1>
          {description && <div className="mt-1 text-muted-foreground">{description}</div>}
          {children && <div className="mt-6">{children}</div>}
        </div>
      </main>
    </div>
  );
}

function InvalidLink() {
  useEffect(() => forgetApprovalToken(), []);
  return <ApprovalLayout title="Link inválido" description={<p>{INVALID_APPROVAL_LINK_MESSAGE}</p>} />;
}

/** `/aprovar`: o cliente vê os posts do período e decide (APR-03.4–03.7, APR-03.9). */
export function PublicApprovalPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const [token, setToken] = useState(() => takeApprovalToken(location.hash));

  useEffect(() => {
    // O token sai da barra de endereço e do histórico assim que é guardado na aba.
    if (!location.hash) return;
    setToken(takeApprovalToken(location.hash));
    void navigate({ pathname: location.pathname }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.hash]);

  if (!token) return <InvalidLink />;
  return <ApprovalOverview key={token} token={token} />;
}

function ApprovalOverview({ token }: { token: string }) {
  const queryKey = ['public-approval', token];
  const query = useQuery({
    queryKey,
    queryFn: () => publicApprovalApi.inspect(token),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [invalid, setInvalid] = useState(false);
  /** Posts cuja decisão foi recusada por terem mudado (APR-03.6). */
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set());

  if (invalid || hasCode(query.error, 'APPROVAL_LINK_INVALID')) return <InvalidLink />;
  if (query.isPending) {
    return (
      <ApprovalLayout title="Aprovação de posts">
        <LoadingState rows={3} label="Carregando os posts…" />
      </ApprovalLayout>
    );
  }
  if (query.isError) {
    return (
      <ApprovalLayout title="Aprovação de posts">
        <ErrorState error={new Error(publicErrorMessage(query.error))} onRetry={() => void query.refetch()} />
      </ApprovalLayout>
    );
  }

  return (
    <ApprovalDetails
      data={query.data}
      token={token}
      queryKey={queryKey}
      changed={changed}
      onChanged={(postId) => {
        setChanged((current) => new Set(current).add(postId));
        void query.refetch();
      }}
      onDecided={(postId) =>
        setChanged((current) => {
          const next = new Set(current);
          next.delete(postId);
          return next;
        })
      }
      onInvalid={() => setInvalid(true)}
    />
  );
}

interface DetailsProps {
  data: ApprovalInspectResponse;
  token: string;
  queryKey: readonly unknown[];
  changed: ReadonlySet<string>;
  onChanged: (postId: string) => void;
  onDecided: (postId: string) => void;
  onInvalid: () => void;
}

function ApprovalDetails({ data, token, queryKey, changed, onChanged, onDecided, onInvalid }: DetailsProps) {
  const posts = [...data.posts].sort((a, b) => a.at.localeCompare(b.at));
  const approved = posts.filter((post) => post.status === 'APPROVED').length;
  const days = groupByDay(posts, data.timezone);
  const progressId = useId();

  return (
    <ApprovalLayout
      agencyName={data.agencyName}
      title={`Posts de ${data.locationName}`}
      description={
        <>
          <p>
            {data.clientName ? `${data.clientName}, ` : ''}
            {data.clientName ? 'a' : 'A'} {data.agencyName} preparou estes posts para{' '}
            {formatPeriod(data.fromDate, data.toDate)}. Aprove cada um ou peça um ajuste.
          </p>
        </>
      }
    >
      <div className="space-y-8">
        <section aria-labelledby={progressId} className="rounded-lg border bg-card p-4">
          <p id={progressId} className="font-semibold" aria-live="polite">
            {approved} de {posts.length} aprovados
          </p>
          <div aria-hidden className="mt-2 h-2 overflow-hidden rounded-full bg-secondary">
            <div
              className="h-full rounded-full bg-success transition-[width]"
              style={{ width: posts.length ? `${(approved / posts.length) * 100}%` : '0%' }}
            />
          </div>
        </section>

        {posts.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
            Nenhum post para aprovar neste período por enquanto.
          </p>
        ) : (
          days.map(({ date, items }) => (
            <section key={date} aria-labelledby={`dia-${date}`} className="space-y-4">
              <h2 id={`dia-${date}`} className="text-base font-semibold">
                {capitalize(dayFormat.format(fromIsoDate(date)))}
              </h2>
              <ul className="space-y-4">
                {items.map((post) => (
                  <li key={post.id}>
                    <PostCard
                      post={post}
                      token={token}
                      timezone={data.timezone}
                      queryKey={queryKey}
                      changed={changed.has(post.id)}
                      onChanged={onChanged}
                      onDecided={onDecided}
                      onInvalid={onInvalid}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </ApprovalLayout>
  );
}

function groupByDay(posts: readonly ApprovalPostView[], timezone: string) {
  const days: Array<{ date: string; items: ApprovalPostView[] }> = [];
  for (const post of posts) {
    const date = localDate(new Date(post.at), timezone);
    const last = days[days.length - 1];
    if (last?.date === date) last.items.push(post);
    else days.push({ date, items: [post] });
  }
  return days;
}

function toPreview(post: ApprovalPostView): { targets: PreviewTarget[]; media: PreviewMedia[] } {
  const targets = post.targets.map(
    (target, index) =>
      ({
        key: `${target.platform}-${index}`,
        platform: target.platform,
        format: target.format,
        caption: target.caption,
        account: { name: target.accountName, avatarUrl: target.accountAvatarUrl },
      }) as PreviewTarget,
  );
  const media = post.media.map((item, index) => ({ id: `${post.id}-${index}`, ...item }));
  return { targets, media };
}

interface PostCardProps {
  post: ApprovalPostView;
  token: string;
  timezone: string;
  queryKey: readonly unknown[];
  changed: boolean;
  onChanged: (postId: string) => void;
  onDecided: (postId: string) => void;
  onInvalid: () => void;
}

function PostCard({
  post,
  token,
  timezone,
  queryKey,
  changed,
  onChanged,
  onDecided,
  onInvalid,
}: PostCardProps) {
  const client = useQueryClient();
  const titleId = useId();
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState<Decision | null>(null);
  const time = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  }).format(new Date(post.at));
  const platforms = [...new Set(post.targets.map((t) => PLATFORM_LABELS[t.platform]))].join(', ');
  const status = CLIENT_STATUS[post.status];
  const { targets, media } = toPreview(post);
  const comments = post.targets.filter((t) => t.firstComment);

  const decide = useMutation({
    mutationFn: ({ decision, comment }: { decision: Decision; comment?: string }) =>
      publicApprovalApi.decide({
        token,
        postId: post.id,
        version: post.version,
        decision,
        ...(comment ? { comment } : {}),
      }),
    onSuccess: (updated, { decision }) => {
      client.setQueryData<ApprovalInspectResponse>(queryKey, (current) =>
        current
          ? { ...current, posts: current.posts.map((p) => (p.id === updated.id ? updated : p)) }
          : current,
      );
      setAsking(false);
      setDone(decision);
      onDecided(post.id);
    },
    onError: (error) => {
      if (hasCode(error, 'APPROVAL_LINK_INVALID')) onInvalid();
      else if (hasCode(error, 'POST_VERSION_CONFLICT')) {
        setAsking(false);
        onChanged(post.id);
      }
    },
  });

  const handledError =
    decide.isError &&
    !hasCode(decide.error, 'POST_VERSION_CONFLICT') &&
    !hasCode(decide.error, 'APPROVAL_LINK_INVALID');

  return (
    <article aria-labelledby={titleId} className="min-w-0 rounded-lg border bg-card p-4 sm:p-5">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="font-semibold">
          {time} · {platforms}
        </h3>
        <span className="flex flex-wrap items-center gap-2">
          <CollabBadge collaborators={postCollaborators(post.targets)} />
          {status && <Badge tone={status.tone}>{status.label}</Badge>}
        </span>
      </header>

      {changed && (
        <div role="alert" className="mt-3 flex gap-2 rounded-md bg-warning-soft px-3 py-2.5 text-warning">
          <MessageSquareWarning aria-hidden className="mt-0.5 size-4 shrink-0" />
          <p className="min-w-0">{POST_CHANGED_MESSAGE}</p>
        </div>
      )}

      <PostPreviews targets={targets} media={media} className="mt-4 min-w-0" />

      {comments.length > 0 && (
        <dl className="mt-4 space-y-2 text-sm">
          {comments.map((target, index) => (
            <div key={`${target.platform}-${index}`}>
              <dt className="font-medium">Primeiro comentário no {PLATFORM_LABELS[target.platform]}</dt>
              <dd className="mt-0.5 break-words whitespace-pre-wrap text-muted-foreground">
                {target.firstComment}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {post.status === 'CHANGES_REQUESTED' && post.lastClientComment && (
        <div className="mt-4 rounded-md bg-secondary px-3 py-2.5 text-sm">
          <p className="font-medium">Seu pedido de ajuste</p>
          <p className="mt-0.5 break-words whitespace-pre-wrap">{post.lastClientComment}</p>
        </div>
      )}

      {done && post.status !== 'PENDING_CLIENT' && (
        <p role="status" className="mt-4 flex items-center gap-2 text-sm font-medium">
          <CircleCheck aria-hidden className="size-4 shrink-0 text-success" />
          {done === 'APPROVE' ? 'Post aprovado. Obrigado!' : 'Pedido de ajuste enviado à agência.'}
        </p>
      )}

      {post.status === 'PENDING_CLIENT' && (
        <div className="mt-4 space-y-3">
          {handledError && <FormError>{publicErrorMessage(decide.error)}</FormError>}
          {asking ? (
            <ChangesForm
              busy={decide.isPending}
              onCancel={() => setAsking(false)}
              onSubmit={(comment) => decide.mutate({ decision: 'REQUEST_CHANGES', comment })}
            />
          ) : (
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button
                size="lg"
                className="w-full sm:w-auto"
                disabled={decide.isPending}
                aria-busy={decide.isPending}
                onClick={() => decide.mutate({ decision: 'APPROVE' })}
              >
                {decide.isPending ? <Loader aria-hidden className="animate-spin" /> : <Check aria-hidden />}
                Aprovar
              </Button>
              <Button
                size="lg"
                variant="outline"
                className="w-full sm:w-auto"
                disabled={decide.isPending}
                onClick={() => setAsking(true)}
              >
                Pedir ajuste
              </Button>
            </div>
          )}
        </div>
      )}
    </article>
  );
}

function ChangesForm({
  busy,
  onCancel,
  onSubmit,
}: {
  busy: boolean;
  onCancel: () => void;
  onSubmit: (comment: string) => void;
}) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => ref.current?.focus(), []);

  return (
    <form
      noValidate
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const text = comment.trim();
        if (!text) {
          setError('Escreva o que precisa mudar.');
          ref.current?.focus();
          return;
        }
        onSubmit(text);
      }}
    >
      <label htmlFor={id} className="block text-sm font-medium">
        O que precisa mudar?
      </label>
      <TextArea
        ref={ref}
        id={id}
        value={comment}
        maxLength={COMMENT_MAX}
        required
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-count${error ? ` ${id}-error` : ''}`}
        disabled={busy}
        onChange={(event) => {
          setComment(event.target.value);
          if (error) setError(null);
        }}
      />
      <div className="flex flex-wrap justify-between gap-2 text-xs">
        {error ? (
          <p id={`${id}-error`} className="text-destructive">
            {error}
          </p>
        ) : (
          <span />
        )}
        <p id={`${id}-count`} className={cn('text-muted-foreground tabular')}>
          {comment.length} de {COMMENT_MAX} caracteres
        </p>
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          size="lg"
          variant="outline"
          className="w-full sm:w-auto"
          disabled={busy}
          onClick={onCancel}
        >
          Cancelar
        </Button>
        <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy} aria-busy={busy}>
          {busy && <Loader aria-hidden className="animate-spin" />}
          Enviar pedido de ajuste
        </Button>
      </div>
    </form>
  );
}
