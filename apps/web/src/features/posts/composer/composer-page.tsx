import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FormProvider, useForm, useFormContext, useWatch } from 'react-hook-form';
import { Link, useBlocker, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CircleAlert, Copy, Loader, Repeat, RotateCw } from 'lucide-react';
import { toast } from 'sonner';
import {
  COMMENT_RULES,
  PLATFORM_LABELS,
  normalizeInstagramHandle,
  type AssetDto,
  type PostDetail,
  type PostLabels,
  type PostTargetStatus,
  type PostValidationTargetIssues,
  type SocialAccountDto,
  type SocialPlatform,
} from '@crmsociais/shared';
import { FormError, Notice } from '@/components/auth/form-parts';
import { PageHeader } from '@/components/page-header';
import { ErrorState, LoadingState } from '@/components/states';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ApprovalBar } from '@/features/approvals/approval-bar';
import { connectionsApi, connectionsKeys } from '@/features/connections/connections-api';
import { isNativePost, NativeBadge, NativeLink, nativePermalink } from '@/features/history/native-post';
import { labelsApi, labelsKeys } from '@/features/labels/labels-api';
import { EMPTY_LABELS, labelErrorMessage } from '@/features/labels/labels-ui';
import { PostLabelsField } from '@/features/labels/post-labels-field';
import { useCurrentLocation } from '@/features/location/location-context';
import { AddToQueueAction, QUEUE_PARAM, queueSearch } from '@/features/queues/add-to-queue-action';
import { queuePath } from '@/features/queues/queue-picker-dialog';
import { QueueOrigin } from '@/features/queues/queue-post-icon';
import { queuesApi, queuesKeys } from '@/features/queues/queues-api';
import { ApiError } from '@/lib/http';
import { locationApi } from '@/lib/location-api';
import { useCan } from '@/lib/permissions';
import { postErrorMessage, postValidationIssues } from '../post-errors';
import { postsApi, postsKeys } from '../posts-api';
import { PostPreviews, PreviewLayout, type PreviewMedia, type PreviewTarget } from '../previews';
import { AccountPicker, pickableAccounts, reconnectPath } from './account-picker';
import {
  buildTargets,
  captionLimits,
  commentLimits,
  HOUR_PATTERN,
  newPostValues,
  postValues,
  toCreateBody,
  toUpdateBody,
  type ComposerTarget,
  type ComposerValues,
} from './composer-form';
import { CharCounter, FieldIssues, TextArea } from './fields';
import { issueCount, liveIssues, mergeIssues, messagesAt, type TargetIssues } from './issues';
import { MediaField } from './media-field';
import { NetworkSettings } from './network-settings';
import { ScheduleActions } from './schedule-dialog';
import { TargetsPanel } from './targets-panel';

export const assetKey = (locationId: string, assetId: string) => ['asset', locationId, assetId] as const;
export const calendarPath = (locationId: string) => `/l/${locationId}/calendario`;
export const postPath = (locationId: string, postId: string) => `/l/${locationId}/posts/${postId}`;

/** Destinos que já saíram para publicação: o post fica só para leitura (AGE-04.2). */
const LOCKED: readonly PostTargetStatus[] = ['QUEUED', 'PUBLISHING', 'RETRYING', 'PUBLISHED'];

/** `posts/novo?data=AAAA-MM-DD&hora=HH:mm&conta=<id>` (CMP-08.1, CMP-08.4). */
export function NewPostPage() {
  const location = useCurrentLocation();
  const [params] = useSearchParams();
  const locationId = location?.id ?? '';
  const accounts = useQuery({
    queryKey: connectionsKeys.accounts(locationId),
    queryFn: ({ signal }) => connectionsApi.listAccounts(locationId, signal),
    enabled: Boolean(locationId),
  });
  const prefill = useMemo(() => {
    const accountId = params.get('conta');
    const known = accounts.data?.find((a) => a.id === accountId && a.status !== 'DISCONNECTED');
    return newPostValues({
      date: params.get('data'),
      time: params.get('hora'),
      accountId: known?.id ?? null,
    });
  }, [params, accounts.data]);

  if (!location) return null;
  if (accounts.isPending) return <LoadingState rows={6} label="Carregando o composer…" />;
  if (accounts.isError) return <ErrorState error={accounts.error} onRetry={() => void accounts.refetch()} />;
  const queueMode = params.has(QUEUE_PARAM);
  return (
    <Composer
      locationId={locationId}
      timeZone={location.timezone}
      accounts={accounts.data}
      initial={prefill}
      draftSecondary={queueMode}
      scheduleActions={(context) => (
        <ComposerExitActions
          context={context}
          locationId={locationId}
          timeZone={location.timezone}
          accounts={accounts.data}
          queueMode={queueMode}
        />
      )}
    />
  );
}

/**
 * Saídas do rodapé: "Adicionar à fila" (FIL-02.1), "Publicar agora" e "Agendar". Em modo fila
 * (`?fila=`), "Adicionar à fila" é o botão principal e as outras saem.
 */
function ComposerExitActions({
  context,
  locationId,
  timeZone,
  accounts,
  queueMode,
}: {
  context: ComposerActionContext;
  locationId: string;
  timeZone: string;
  accounts: SocialAccountDto[];
  queueMode: boolean;
}) {
  return (
    <>
      <AddToQueueAction context={context} locationId={locationId} accounts={accounts} primary={queueMode} />
      {!queueMode && (
        <ScheduleActions context={context} locationId={locationId} timeZone={timeZone} accounts={accounts} />
      )}
    </>
  );
}

/** `posts/:postId`: o mesmo composer com o post salvo (CMP-04.1; link do e-mail de falha, AGE-08.6). */
export function EditPostPage() {
  const location = useCurrentLocation();
  const { postId = '' } = useParams();
  const [params] = useSearchParams();
  const locationId = location?.id ?? '';
  const post = useQuery({
    queryKey: postsKeys.detail(locationId, postId),
    queryFn: ({ signal }) => postsApi.get(locationId, postId, signal),
    enabled: Boolean(locationId && postId),
  });
  const accounts = useQuery({
    queryKey: connectionsKeys.accounts(locationId),
    queryFn: ({ signal }) => connectionsApi.listAccounts(locationId, signal),
    enabled: Boolean(locationId),
  });
  const media = useQueries({
    queries: (post.data?.mediaAssetIds ?? []).map((assetId) => ({
      queryKey: assetKey(locationId, assetId),
      queryFn: ({ signal }: { signal: AbortSignal }) => locationApi.getAsset(locationId, assetId, signal),
      staleTime: Infinity,
    })),
  });

  if (!location) return null;
  const failed = [post, accounts, ...media].find((query) => query.isError);
  if (failed) {
    return (
      <ErrorState
        error={failed.error}
        onRetry={() => {
          void post.refetch();
          void accounts.refetch();
        }}
      />
    );
  }
  if (!post.data || !accounts.data || media.some((query) => !query.data)) {
    return <LoadingState rows={6} label="Carregando o post…" />;
  }
  const assets = media.map((query) => query.data as AssetDto);
  const queueMode = params.has(QUEUE_PARAM) && post.data.status === 'DRAFT';
  return (
    <>
      <Composer
        // Recarregar ou salvar traz outra versão: o formulário recomeça dela.
        key={`${post.data.id}:${post.data.version}`}
        locationId={locationId}
        timeZone={location.timezone}
        accounts={accounts.data}
        post={post.data}
        initial={postValues(post.data, assets, location.timezone)}
        notice={<QueueOrigin locationId={locationId} post={post.data} />}
        draftSecondary={queueMode}
        scheduleActions={(context) => (
          <ComposerExitActions
            context={context}
            locationId={locationId}
            timeZone={location.timezone}
            accounts={accounts.data}
            queueMode={queueMode}
          />
        )}
      />
      {/* Post publicado direto na rede não vai à aprovação (HIS-02.7). */}
      {!isNativePost(post.data) && <ApprovalBar locationId={locationId} post={post.data} />}
      <TargetsPanel locationId={locationId} postId={postId} timeZone={location.timezone} />
    </>
  );
}

/**
 * O que o rodapé do composer entrega às ações de agendar (tarefa 13): o corpo atual do post e uma
 * função que salva antes de agendar.
 */
export interface ComposerActionContext {
  post: PostDetail | null;
  values: () => ComposerValues;
  targets: readonly ComposerTarget[];
  issues: readonly TargetIssues[];
  dirty: boolean;
  save: () => Promise<PostDetail | null>;
}

/** Item de fila aberto no composer (FIL-02.4): sem dia, agendamento, aprovação nem série. */
export interface ComposerQueueItem {
  queueId: string;
  itemId: string;
}

export function Composer({
  locationId,
  timeZone,
  accounts,
  post,
  initial,
  scheduleActions,
  queueItem,
  notice,
  draftSecondary = false,
}: {
  locationId: string;
  timeZone: string;
  accounts: SocialAccountDto[];
  post?: PostDetail;
  initial: ComposerValues;
  /** Ponto de extensão da tarefa 13: "Agendar", "Reagendar" e "Publicar agora" (só MANAGER). */
  scheduleActions?: (context: ComposerActionContext) => ReactNode;
  /** Composer do item da fila: salva por `PUT queues/:queueId/items/:itemId` e volta para a fila. */
  queueItem?: ComposerQueueItem;
  /** Aviso no topo do formulário (ex.: "Da fila: <nome>", FIL-04.2). */
  notice?: ReactNode;
  /** "Salvar rascunho" fica secundário quando outra saída é a principal (modo fila). */
  draftSecondary?: boolean;
}) {
  const location = useCurrentLocation();
  const can = useCan();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const form = useForm<ComposerValues>({ defaultValues: initial });
  const { control, register, getValues, reset, setValue, watch, formState } = form;
  const values = useWatch({ control }) as ComposerValues;
  const deferred = useDeferredValue(values);
  const [serverIssues, setServerIssues] = useState<PostValidationTargetIssues[]>([]);
  const [conflict, setConflict] = useState(false);
  const [choosingScope, setChoosingScope] = useState(false);
  const [labels, setLabels] = useState<PostLabels>(post?.labels ?? EMPTY_LABELS);

  const archived = location?.status === 'ARCHIVED';
  const locked = Boolean(post?.targets.some((target) => LOCKED.includes(target.status)));
  // Item da fila: criar, editar e remover itens exigem `POSTS_PUBLISH` (FIL-05.1).
  const canEdit = can(queueItem ? 'POSTS_PUBLISH' : 'POSTS_EDIT') && !archived;
  // Publicado direto na rede (HIS-02.9): só leitura, menos categoria e tags.
  const native = Boolean(post && isNativePost(post));
  const readOnly = !canEdit || locked || native;
  const isDraft = !post || post.status === 'DRAFT';

  const initialTargets = useMemo(() => initial.accountIds, [initial.accountIds]);
  const pickable = useMemo(() => pickableAccounts(accounts, initialTargets), [accounts, initialTargets]);
  const targets = useMemo(() => buildTargets(deferred, accounts), [deferred, accounts]);
  // O post nativo já saiu na rede e nada nele é agendado: a validação de envio não vale (HIS-02.9).
  const issues = useMemo(
    () =>
      native
        ? []
        : mergeIssues(
            liveIssues(
              targets,
              { caption: deferred.caption, firstComment: deferred.firstComment, media: deferred.media },
              accounts,
            ),
            serverIssues,
            accounts,
          ),
    [native, targets, deferred, accounts, serverIssues],
  );
  const platforms = [...new Set(targets.map((target) => target.platform))];
  const instagramUsernames = useMemo(() => {
    const chosen = new Set(targets.filter((t) => t.platform === 'INSTAGRAM').map((t) => t.accountId));
    return accounts.flatMap((account) =>
      chosen.has(account.id) && account.username ? [normalizeInstagramHandle(account.username)] : [],
    );
  }, [targets, accounts]);

  // Os problemas do servidor valem para o que foi enviado: qualquer mudança os descarta.
  useEffect(() => {
    const subscription = watch(() => setServerIssues((current) => (current.length ? [] : current)));
    return () => subscription.unsubscribe();
  }, [watch]);

  // Saída com alterações (CMP-04.8): navegação interna pelo `useBlocker`, fechar a aba pelo navegador.
  const dirty = formState.isDirty && !readOnly;
  const leaving = useRef(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && !leaving.current && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Ocorrência de uma série ativa: salvar pergunta "Só esta" ou "Esta e as próximas" (LOP-03.1, 03.2).
  const activeSeriesId = post?.seriesId && !post.series?.endedAt ? post.seriesId : null;

  const save = useMutation({
    mutationFn: async (scope: SaveScope = 'one'): Promise<PostDetail> => {
      const current = getValues();
      if (post && queueItem) {
        const { plannedAt: _plannedAt, ...body } = toUpdateBody(current, accounts, timeZone, post.version, {
          includePlannedAt: false,
        });
        return queuesApi.updateItem(locationId, queueItem.queueId, queueItem.itemId, body);
      }
      if (post) {
        const saved = await postsApi.update(
          locationId,
          post.id,
          toUpdateBody(current, accounts, timeZone, post.version, { includePlannedAt: isDraft }),
        );
        // A série copia o conteúdo já salvo da ocorrência (seção 3.4): o PATCH vem antes.
        if (scope === 'following' && activeSeriesId) {
          try {
            await postsApi.updateSeries(locationId, activeSeriesId, { fromPostId: post.id });
          } catch (error) {
            toast.error(`Esta ocorrência foi salva, mas as próximas não mudaram. ${postErrorMessage(error)}`);
            throw new SeriesNotUpdated(saved);
          }
        }
        return saved;
      }
      // O post novo nasce marcado (CAT-03.1).
      return postsApi.create(locationId, {
        ...toCreateBody(current, accounts, timeZone),
        ...(labels.category && { categoryId: labels.category.id }),
        ...(labels.tags.length > 0 && { tagIds: labels.tags.map((tag) => tag.id) }),
      });
    },
    onSuccess: async (saved, scope) => {
      const current = getValues();
      for (const asset of current.media) queryClient.setQueryData(assetKey(locationId, asset.id), asset);
      if (queueItem) {
        queryClient.setQueryData(queuesKeys.item(locationId, queueItem.queueId, queueItem.itemId), saved);
        await queryClient.invalidateQueries({ queryKey: queuesKeys.detail(locationId, queueItem.queueId) });
        toast.success('Item da fila salvo.');
        leaving.current = true;
        reset(current);
        navigate(queuePath(locationId, queueItem.queueId));
        return;
      }
      queryClient.setQueryData(postsKeys.detail(locationId, saved.id), saved);
      await queryClient.invalidateQueries({ queryKey: postsKeys.all(locationId) });
      toast.success(
        scope === 'following'
          ? 'Alterações salvas nesta e nas próximas ocorrências.'
          : saved.status === 'DRAFT'
            ? 'Rascunho salvo.'
            : 'Alterações salvas.',
      );
      if (!post) {
        leaving.current = true;
        reset(current);
        // Em modo fila, a escolha da fila segue com o rascunho salvo.
        navigate(`${postPath(locationId, saved.id)}${queueSearch(params.get(QUEUE_PARAM))}`, {
          replace: true,
        });
      }
    },
    onError: async (error) => {
      if (error instanceof SeriesNotUpdated) {
        // O post mudou de versão: guarda a nova para o formulário não dar conflito ao salvar de novo.
        queryClient.setQueryData(postsKeys.detail(locationId, error.saved.id), error.saved);
        await queryClient.invalidateQueries({ queryKey: postsKeys.all(locationId) });
        return;
      }
      if (error instanceof ApiError && error.code === 'POST_VERSION_CONFLICT') setConflict(true);
      setServerIssues(postValidationIssues(error));
    },
  });

  /**
   * Categoria e tags do post salvo (CAT-03.1, CAT-03.2): salvam na hora pela rota de labels, sem o
   * "Salvar" e sem mexer na versão. Mudanças seguidas vão em ordem (mesmo `scope`); em erro, volta.
   */
  const saveLabels = useMutation({
    scope: { id: `labels:${post?.id ?? 'novo'}` },
    mutationFn: (next: PostLabels) => {
      const body = { categoryId: next.category?.id ?? null, tagIds: next.tags.map((tag) => tag.id) };
      if (queueItem)
        return labelsApi.setQueueItemLabels(locationId, queueItem.queueId, queueItem.itemId, body);
      return labelsApi.setPostLabels(locationId, post?.id ?? '', body);
    },
    onMutate: (next) => {
      const previous = labels;
      setLabels(next);
      return { previous };
    },
    onError: (error, _next, context) => {
      if (context) setLabels(context.previous);
      toast.error(`A categoria e as tags não foram salvas. ${labelErrorMessage(error)}`);
    },
    onSuccess: async (_result, next) => {
      const withLabels = (old: PostDetail | undefined) => (old ? { ...old, labels: next } : old);
      if (queueItem) {
        queryClient.setQueryData(
          queuesKeys.item(locationId, queueItem.queueId, queueItem.itemId),
          withLabels,
        );
        void queryClient.invalidateQueries({ queryKey: queuesKeys.detail(locationId, queueItem.queueId) });
      } else if (post) {
        queryClient.setQueryData(postsKeys.detail(locationId, post.id), withLabels);
      }
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: postsKeys.all(locationId) }),
        queryClient.invalidateQueries({ queryKey: labelsKeys.all(locationId) }),
      ]);
    },
  });
  const labelsStatus = saveLabels.isPending
    ? 'Salvando a categoria e as tags…'
    : saveLabels.isSuccess
      ? 'Categoria e tags salvas.'
      : null;

  const saveNow = async (scope: SaveScope = 'one') => {
    try {
      return await save.mutateAsync(scope);
    } catch {
      return null;
    }
  };
  const saveScoped = (scope: SaveScope) => {
    setChoosingScope(false);
    void saveNow(scope);
  };

  const noTargets = values.accountIds.length === 0;
  const total = issueCount(issues);
  const baseCaptionIssues = messagesAt(
    issues,
    'caption',
    (entry) => !hasOwn(entry, targets, 'captionOverride'),
  );
  const baseCommentIssues = messagesAt(
    issues,
    'firstComment',
    (entry) => !hasOwn(entry, targets, 'firstCommentOverride'),
  );
  const mediaIssues = messagesAt(issues, 'media');
  const commentPlatforms = platforms.filter((platform) => COMMENT_RULES[platform]);
  const noPermission = values.firstComment.trim()
    ? pickable.filter(
        (account) =>
          values.accountIds.includes(account.id) && COMMENT_RULES[account.platform] && !account.canComment,
      )
    : [];
  const saveError =
    save.isError &&
    !conflict &&
    !(save.error instanceof SeriesNotUpdated) &&
    postValidationIssues(save.error).length === 0
      ? postErrorMessage(save.error)
      : null;

  const previewTargets = useMemo(
    () => toPreviewTargets(targets, accounts, deferred.caption),
    [targets, accounts, deferred.caption],
  );
  const previewMedia = useMemo<PreviewMedia[]>(
    () =>
      deferred.media.flatMap((item) =>
        item.kind === 'DOCUMENT'
          ? []
          : [{ id: item.id, url: item.publicUrl, kind: item.kind, width: item.width, height: item.height }],
      ),
    [deferred.media],
  );

  const formBody = (
    <div className="space-y-8">
      {!canEdit && <Notice>Você tem acesso só de leitura.</Notice>}
      {native && post && <NativeNotice post={post} />}
      {canEdit && locked && !native && (
        <Notice>Parte do post já saiu para publicação. Ele fica só para leitura.</Notice>
      )}
      {notice}

      {total > 0 && (
        <section aria-labelledby="composer-problemas" className="rounded-lg border border-destructive/40 p-4">
          <h2 id="composer-problemas" className="flex items-center gap-2 font-semibold">
            <CircleAlert aria-hidden className="size-4 text-destructive" />
            {total === 1 ? '1 problema para corrigir' : `${total} problemas para corrigir`}
          </h2>
          <ul className="mt-2 space-y-2">
            {issues
              .filter((entry) => entry.issues.length > 0)
              .map((entry) => (
                <li key={entry.accountId}>
                  <p className="font-medium">
                    {entry.accountName} · {PLATFORM_LABELS[entry.platform]}
                  </p>
                  <ul className="list-disc pl-5 text-destructive">
                    {entry.issues.map((issue) => (
                      <li key={`${issue.field}:${issue.message}`}>{issue.message}</li>
                    ))}
                  </ul>
                </li>
              ))}
          </ul>
        </section>
      )}

      <AccountPicker
        locationId={locationId}
        accounts={pickable}
        value={values.accountIds}
        onChange={(next) => setValue('accountIds', next, { shouldDirty: true })}
        readOnly={readOnly}
      />

      <fieldset disabled={readOnly} className="space-y-8">
        <legend className="sr-only">Texto do post</legend>
        <div className="space-y-1.5">
          <label htmlFor="composer-legenda" className="block font-semibold">
            Legenda
          </label>
          <TextArea
            id="composer-legenda"
            className="min-h-40"
            aria-describedby={`composer-legenda-contador${baseCaptionIssues.length ? ' composer-legenda-erro' : ''}`}
            aria-invalid={baseCaptionIssues.length > 0}
            {...register('caption')}
          />
          <CharCounter
            id="composer-legenda-contador"
            text={values.caption}
            limits={captionLimits(targets.filter((target) => target.captionOverride === null))}
          />
          <FieldIssues id="composer-legenda-erro" messages={baseCaptionIssues} />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="composer-comentario" className="block font-semibold">
            Primeiro comentário
          </label>
          <p id="composer-comentario-dica" className="text-xs text-muted-foreground">
            Só sai no Instagram e no Facebook, logo depois do post.
          </p>
          <TextArea
            id="composer-comentario"
            className="min-h-20"
            aria-describedby={`composer-comentario-dica composer-comentario-contador${baseCommentIssues.length ? ' composer-comentario-erro' : ''}`}
            aria-invalid={baseCommentIssues.length > 0}
            {...register('firstComment')}
          />
          <CharCounter
            id="composer-comentario-contador"
            text={values.firstComment}
            limits={commentLimits(commentPlatforms)}
          />
          <FieldIssues id="composer-comentario-erro" messages={baseCommentIssues} />
          {noPermission.map((account) => (
            <p key={account.id} className="flex flex-wrap items-center gap-1.5 text-sm text-warning">
              <CircleAlert aria-hidden className="size-4" />
              {account.name}: esta conta não tem permissão para comentar.
              <Link
                to={reconnectPath(locationId)}
                className="font-medium text-primary underline-offset-4 hover:underline"
                aria-label={`Reconectar ${account.name} para comentar`}
              >
                Reconectar
              </Link>
            </p>
          ))}
        </div>
      </fieldset>

      <MediaField
        locationId={locationId}
        value={values.media}
        onChange={(next) => setValue('media', next, { shouldDirty: true })}
        readOnly={readOnly}
        canUpload={can('MEDIA_UPLOAD') && !readOnly}
        issues={<FieldIssues id="composer-midia-erro" messages={mediaIssues} />}
      />

      <NetworkSettings
        platforms={platforms}
        issues={issues}
        readOnly={readOnly}
        instagramUsernames={instagramUsernames}
      />

      <PostLabelsField
        locationId={locationId}
        value={labels}
        onChange={(next) => (post ? saveLabels.mutate(next) : setLabels(next))}
        // Marcação interna: vale mesmo com o post já enviado ou publicado (CAT-03.2).
        readOnly={!canEdit}
        savesImmediately={Boolean(post)}
        status={labelsStatus}
      />

      {!queueItem && <PlannedDay timeZone={timeZone} post={post ?? null} readOnly={readOnly} />}

      <FormError>{saveError}</FormError>

      {!readOnly && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
          {noTargets && (
            <p className="mr-auto text-muted-foreground">Escolha ao menos uma conta para salvar.</p>
          )}
          <Button
            variant={isDraft && !draftSecondary ? 'default' : 'outline'}
            size="lg"
            disabled={noTargets || save.isPending}
            aria-busy={save.isPending}
            onClick={() => (activeSeriesId ? setChoosingScope(true) : void saveNow())}
          >
            {save.isPending && <Loader aria-hidden className="animate-spin" />}
            {queueItem ? 'Salvar item' : isDraft ? 'Salvar rascunho' : 'Salvar alterações'}
          </Button>
          {scheduleActions?.({
            post: post ?? null,
            values: getValues,
            targets,
            issues,
            dirty,
            save: saveNow,
          })}
        </div>
      )}
    </div>
  );

  const title = queueItem
    ? 'Editar item da fila'
    : native
      ? 'Post publicado na rede'
      : post
        ? 'Editar post'
        : 'Novo post';
  return (
    <FormProvider {...form}>
      <PageHeader
        title={title}
        actions={
          <Button asChild variant="ghost">
            {queueItem ? (
              <Link to={queuePath(locationId, queueItem.queueId)}>
                <ArrowLeft aria-hidden />
                Voltar à fila
              </Link>
            ) : (
              <Link to={calendarPath(locationId)}>
                <ArrowLeft aria-hidden />
                Voltar ao calendário
              </Link>
            )}
          </Button>
        }
      />
      <form onSubmit={(event) => event.preventDefault()} aria-label={title}>
        <PreviewLayout
          form={formBody}
          preview={<PostPreviews targets={previewTargets} media={previewMedia} />}
        />
      </form>

      <AlertDialog open={blocker.state === 'blocked'} onOpenChange={(open) => !open && blocker.reset?.()}>
        <AlertDialogContent
          title="Sair sem salvar?"
          description="As alterações deste post ainda não foram salvas e serão perdidas."
        >
          <DialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline">Continuar editando</Button>
            </AlertDialogCancel>
            <Button variant="destructive" onClick={() => blocker.proceed?.()}>
              Sair sem salvar
            </Button>
          </DialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SeriesScopeDialog
        open={choosingScope}
        onOpenChange={setChoosingScope}
        pending={save.isPending}
        onChoose={saveScoped}
      />

      {conflict && post && (
        <VersionConflictDialog
          queryKey={
            queueItem
              ? queuesKeys.item(locationId, queueItem.queueId, queueItem.itemId)
              : postsKeys.detail(locationId, post.id)
          }
          text={getValues()}
          onClose={() => setConflict(false)}
        />
      )}
    </FormProvider>
  );
}

/** Aviso do post importado da rede (HIS-02.9): selo, link e o que ainda dá para mudar. */
function NativeNotice({ post }: { post: PostDetail }) {
  const permalink = nativePermalink(post.targets);
  return (
    <section
      aria-label="Publicado na rede"
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-secondary px-3 py-2.5"
    >
      <NativeBadge />
      <p className="min-w-0 flex-1">
        Este post foi publicado direto na rede e é somente leitura aqui. Só dá para mudar a categoria e as
        tags.
      </p>
      {permalink && <NativeLink href={permalink} />}
    </section>
  );
}

/** Alcance do salvar numa ocorrência: só ela ou ela e as próximas da série (LOP-03.1, 03.2). */
type SaveScope = 'one' | 'following';

/** O post foi salvo, mas o `PUT` da série falhou: o erro já foi avisado em toast. */
class SeriesNotUpdated extends Error {
  constructor(readonly saved: PostDetail) {
    super('SERIES_NOT_UPDATED');
  }
}

/** Escolha ao salvar uma ocorrência (LOP-03.1, LOP-03.2). */
function SeriesScopeDialog({
  open,
  onOpenChange,
  pending,
  onChoose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pending: boolean;
  onChoose: (scope: SaveScope) => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        title="Salvar post recorrente"
        description="Este post faz parte de uma repetição. As ocorrências que já saíram não mudam."
      >
        <DialogFooter>
          <AlertDialogCancel asChild>
            <Button variant="ghost">Voltar</Button>
          </AlertDialogCancel>
          <Button variant="outline" disabled={pending} onClick={() => onChoose('one')}>
            Só esta
          </Button>
          <Button disabled={pending} onClick={() => onChoose('following')}>
            <Repeat aria-hidden />
            Esta e as próximas
          </Button>
        </DialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const hasOwn = (
  entry: TargetIssues,
  targets: readonly ComposerTarget[],
  field: 'captionOverride' | 'firstCommentOverride',
) => targets.some((target) => target.accountId === entry.accountId && target[field] !== null);

function toPreviewTargets(
  targets: readonly ComposerTarget[],
  accounts: readonly SocialAccountDto[],
  caption: string,
) {
  return targets.flatMap((target): PreviewTarget[] => {
    const account = accounts.find((item) => item.id === target.accountId);
    if (!account) return [];
    const common = {
      key: target.accountId,
      format: target.format,
      caption: target.captionOverride ?? caption,
      account: { name: account.name, username: account.username, avatarUrl: account.avatarUrl },
    };
    switch (target.platform) {
      case 'INSTAGRAM':
        return [{ ...common, platform: 'INSTAGRAM' }];
      case 'FACEBOOK':
        return [{ ...common, platform: 'FACEBOOK', options: target.options }];
      case 'TIKTOK':
        return [{ ...common, platform: 'TIKTOK', options: target.options }];
      case 'YOUTUBE':
        return [{ ...common, platform: 'YOUTUBE', options: target.options }];
    }
  });
}

/**
 * Dia e hora pretendidos do rascunho (CMP-08.2), no fuso da sub-conta. Um horário para o post
 * inteiro (CMP-06.7). Post agendado muda de horário por "Reagendar" (tarefa 13).
 */
function PlannedDay({
  timeZone,
  post,
  readOnly,
}: {
  timeZone: string;
  post: PostDetail | null;
  readOnly: boolean;
}) {
  const { register, formState } = useFormContext<ComposerValues>();
  if (post && post.status !== 'DRAFT') {
    return (
      <section aria-labelledby="composer-dia" className="space-y-1">
        <h2 id="composer-dia" className="font-semibold">
          Horário
        </h2>
        <p className="text-muted-foreground">
          {post.scheduledAt
            ? `Agendado para ${new Intl.DateTimeFormat('pt-BR', { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(new Date(post.scheduledAt))} (${timeZone}).`
            : 'Sem horário agendado.'}
        </p>
      </section>
    );
  }
  const hourError = formState.errors.plannedTime?.message;
  return (
    <fieldset disabled={readOnly} className="space-y-3" aria-describedby="composer-dia-dica">
      <legend className="font-semibold" id="composer-dia">
        Dia pretendido
      </legend>
      <p id="composer-dia-dica" className="text-xs text-muted-foreground">
        Onde o rascunho aparece no calendário. Horários em {timeZone}. O horário de publicação é escolhido ao
        agendar.
      </p>
      <div className="flex flex-wrap gap-3">
        <div className="space-y-1.5">
          <label htmlFor="composer-dia-data" className="block font-medium">
            Dia
          </label>
          <Input id="composer-dia-data" type="date" className="w-44" {...register('plannedDate')} />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="composer-dia-hora" className="block font-medium">
            Hora (24 h)
          </label>
          <Input
            id="composer-dia-hora"
            inputMode="numeric"
            placeholder="HH:mm"
            maxLength={5}
            className="w-28 tabular"
            aria-invalid={Boolean(hourError)}
            aria-describedby={hourError ? 'composer-dia-hora-erro' : undefined}
            {...register('plannedTime', {
              validate: (value) =>
                value === '' || HOUR_PATTERN.test(value) || 'Use o formato HH:mm, de 00:00 a 23:59',
            })}
          />
        </div>
      </div>
      {hourError && (
        <p id="composer-dia-hora-erro" className="text-sm text-destructive">
          {hourError}
        </p>
      )}
    </fieldset>
  );
}

/**
 * `POST_VERSION_CONFLICT` (CMP-04.9): nada é descartado sem a escolha. "Copiar meu texto" guarda o
 * texto na área de transferência; "Recarregar" troca o formulário pela versão salva.
 */
function VersionConflictDialog({
  queryKey,
  text,
  onClose,
}: {
  /** Consulta do conteúdo aberto: o post ou o item da fila. */
  queryKey: readonly unknown[];
  text: ComposerValues;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [reloading, setReloading] = useState(false);
  const copy = async () => {
    const parts = [text.caption];
    if (text.firstComment.trim()) parts.push(`Primeiro comentário:\n${text.firstComment}`);
    for (const [platform, network] of Object.entries(text.networks) as [
      SocialPlatform,
      ComposerValues['networks'][SocialPlatform],
    ][]) {
      if (network.caption.trim()) parts.push(`Legenda no ${PLATFORM_LABELS[platform]}:\n${network.caption}`);
      if (network.firstComment.trim())
        parts.push(`Comentário no ${PLATFORM_LABELS[platform]}:\n${network.firstComment}`);
    }
    try {
      await navigator.clipboard.writeText(parts.join('\n\n'));
      toast.success('Texto copiado.');
    } catch {
      toast.error('Não foi possível copiar. Selecione o texto e copie manualmente.');
    }
  };
  const reload = async () => {
    setReloading(true);
    await queryClient.refetchQueries({ queryKey, exact: true });
    setReloading(false);
    onClose();
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader
          title="Outra pessoa salvou este post"
          description="O post mudou desde que você o abriu. Seu texto continua aqui: copie antes de recarregar a versão salva, ou feche para continuar editando."
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => void copy()}>
            <Copy aria-hidden />
            Copiar meu texto
          </Button>
          <Button onClick={() => void reload()} disabled={reloading}>
            {reloading ? <Loader aria-hidden className="animate-spin" /> : <RotateCw aria-hidden />}
            Recarregar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
