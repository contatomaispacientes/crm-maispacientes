import { useEffect, useState } from 'react';
import { Info, TriangleAlert } from 'lucide-react';
import { useFormContext, useWatch } from 'react-hook-form';
import {
  COLLAB_MESSAGES,
  COMMENT_RULES,
  PLATFORM_LABELS,
  POST_RULES,
  suggestFormat,
  supportsCollaborators,
  type PostFormat,
  type SocialPlatform,
} from '@crmsociais/shared';
import { Button } from '@/components/ui/button';
import { AlertDialog, AlertDialogCancel, AlertDialogContent } from '@/components/ui/alert-dialog';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { FORMAT_LABEL } from '../previews/parts';
import { captionLimits, commentLimits, effectiveFormat, type ComposerValues } from './composer-form';
import { CollaboratorsField } from './collaborators-field';
import { CharCounter, FieldIssues, TextArea } from './fields';
import { messagesAt, type TargetIssues } from './issues';

const ORDER: readonly SocialPlatform[] = ['INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'YOUTUBE'];

const TIKTOK_PRIVACY: Record<string, string> = {
  PUBLIC_TO_EVERYONE: 'Todos',
  MUTUAL_FOLLOW_FRIENDS: 'Amigos',
  FOLLOWER_OF_CREATOR: 'Seguidores',
  SELF_ONLY: 'Só eu',
};
const YOUTUBE_PRIVACY: Record<string, string> = {
  PUBLIC: 'Público',
  UNLISTED: 'Não listado',
  PRIVATE: 'Privado',
};
const TIKTOK_TOGGLES = [
  ['allowComments', 'Permitir comentários'],
  ['allowDuet', 'Permitir dueto'],
  ['allowStitch', 'Permitir costura'],
  ['brandContent', 'Conteúdo de marca (parceria paga)'],
  ['brandOrganic', 'Promove a própria marca'],
] as const;

const hasAdjustments = (values: ComposerValues) =>
  ORDER.some(
    (p) => values.networks[p].caption.trim() !== '' || values.networks[p].firstComment.trim() !== '',
  );

/**
 * Ajustes por rede (CMP-04.3, CMP-04.5, CMP-11.1): uma aba por rede escolhida com o formato
 * (sugerido pela mídia) e as opções da rede. "Personalizar por rede" acrescenta em cada aba a
 * legenda e o comentário próprios; desligar com ajustes pede confirmação.
 */
export function NetworkSettings({
  platforms,
  issues,
  readOnly,
  instagramUsernames = [],
}: {
  platforms: readonly SocialPlatform[];
  issues: readonly TargetIssues[];
  readOnly: boolean;
  /** `@` das contas do Instagram escolhidas: não podem ser colaboradoras (COL-01.2). */
  instagramUsernames?: readonly string[];
}) {
  const { control, setValue, getValues } = useFormContext<ComposerValues>();
  const [customize, media, instagram] = useWatch({
    control,
    name: ['customize', 'media', 'networks.INSTAGRAM'],
  });
  const [confirmOff, setConfirmOff] = useState(false);
  const [chosen, setChosen] = useState<SocialPlatform | null>(null);
  const [collabRemoved, setCollabRemoved] = useState(false);

  // Formato sem colaboração (COL-01.3): os colaboradores saem e o aviso explica. Vale também quando
  // o formato muda sozinho, pela mídia (formato sugerido).
  const instagramFormat = effectiveFormat('INSTAGRAM', {
    media,
    networks: { INSTAGRAM: instagram } as ComposerValues['networks'],
  });
  const hasCollaborators = instagram.collaborators.length > 0;
  const collabSupported = supportsCollaborators('INSTAGRAM', instagramFormat);
  useEffect(() => {
    if (collabSupported) {
      // Voltando a um formato com colaboração, o aviso sai.
      setCollabRemoved(false);
      return;
    }
    if (readOnly || !hasCollaborators) return;
    setValue('networks.INSTAGRAM.collaborators', [], { shouldDirty: true });
    setCollabRemoved(true);
  }, [readOnly, hasCollaborators, collabSupported, setValue]);
  const ordered = ORDER.filter((platform) => platforms.includes(platform));
  if (ordered.length === 0) return null;
  const active = chosen && ordered.includes(chosen) ? chosen : ordered[0]!;

  const turnOff = () => {
    for (const platform of ORDER) {
      setValue(`networks.${platform}.caption`, '', { shouldDirty: true });
      setValue(`networks.${platform}.firstComment`, '', { shouldDirty: true });
    }
    setValue('customize', false, { shouldDirty: true });
    setConfirmOff(false);
  };

  return (
    <section aria-labelledby="composer-redes" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="composer-redes" className="font-semibold">
          Ajustes por rede
        </h2>
        <label className="flex items-center gap-2 font-medium">
          <input
            type="checkbox"
            role="switch"
            className="size-4 accent-primary"
            checked={customize}
            disabled={readOnly}
            onChange={(event) => {
              if (event.target.checked) setValue('customize', true, { shouldDirty: true });
              else if (hasAdjustments(getValues())) setConfirmOff(true);
              else setValue('customize', false, { shouldDirty: true });
            }}
          />
          Personalizar por rede
        </label>
      </div>
      <Tabs value={active} onValueChange={(value) => setChosen(value as SocialPlatform)}>
        <TabsList aria-label="Redes do post">
          {ordered.map((platform) => {
            const count = issues
              .filter((entry) => entry.platform === platform)
              .reduce((sum, entry) => sum + entry.issues.length, 0);
            return (
              <TabsTrigger key={platform} value={platform}>
                <PlatformIcon platform={platform} />
                {PLATFORM_LABELS[platform]}
                {count > 0 && (
                  <span className="rounded-full bg-destructive px-1.5 text-xs text-destructive-foreground tabular">
                    {count}
                    <span className="sr-only"> {count === 1 ? 'problema' : 'problemas'}</span>
                  </span>
                )}
              </TabsTrigger>
            );
          })}
        </TabsList>
        {ordered.map((platform) => (
          <TabsContent key={platform} value={platform}>
            <fieldset disabled={readOnly} className="space-y-4">
              <legend className="sr-only">Ajustes do {PLATFORM_LABELS[platform]}</legend>
              <NetworkPanel
                platform={platform}
                customize={customize}
                issues={issues}
                instagramUsernames={instagramUsernames}
                collabRemoved={collabRemoved}
                instagramCollab={platforms.includes('INSTAGRAM') && hasCollaborators}
              />
            </fieldset>
          </TabsContent>
        ))}
      </Tabs>

      <AlertDialog open={confirmOff} onOpenChange={setConfirmOff}>
        <AlertDialogContent
          title="Desligar a personalização?"
          description="As legendas e os comentários próprios de cada rede serão descartados. Todas as redes voltam a usar o texto-base."
        >
          <DialogFooter>
            <AlertDialogCancel asChild>
              <Button variant="outline">Manter ajustes</Button>
            </AlertDialogCancel>
            <Button variant="destructive" onClick={turnOff}>
              Descartar ajustes
            </Button>
          </DialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function NetworkPanel({
  platform,
  customize,
  issues,
  instagramUsernames,
  collabRemoved,
  instagramCollab,
}: {
  platform: SocialPlatform;
  customize: boolean;
  issues: readonly TargetIssues[];
  instagramUsernames: readonly string[];
  /** Os colaboradores saíram porque o formato não aceita (COL-01.3). */
  collabRemoved: boolean;
  /** O post tem destino Instagram com colaboradores (nota do Facebook, COL-05.3). */
  instagramCollab: boolean;
}) {
  const { control, register } = useFormContext<ComposerValues>();
  const [caption, media, networks] = useWatch({ control, name: ['caption', 'media', 'networks'] });
  const network = networks[platform];
  const label = PLATFORM_LABELS[platform];
  const format = effectiveFormat(platform, { media, networks });
  const suggested = suggestFormat(
    platform,
    media.map((item) => ({ kind: item.kind })),
    { link: network.link.trim() || undefined },
  );
  const formats = Object.keys(POST_RULES[platform]) as PostFormat[];
  const mine = (entry: TargetIssues) => entry.platform === platform;
  const ownCaption = customize && network.caption.trim() !== '';
  const ownComment = customize && network.firstComment.trim() !== '';
  const base = `rede-${platform.toLowerCase()}`;
  const formatIssues = messagesAt(issues, 'format', mine);
  const optionIssues = messagesAt(issues, 'options', mine);
  const collabIssues = messagesAt(issues, 'collaborators', mine);
  const captionIssues = ownCaption ? messagesAt(issues, 'caption', mine) : [];
  const commentIssues = ownComment ? messagesAt(issues, 'firstComment', mine) : [];

  return (
    <>
      <div className="space-y-1.5">
        <label htmlFor={`${base}-formato`} className="block font-medium">
          Formato no {label}
        </label>
        <Select
          id={`${base}-formato`}
          aria-describedby={formatIssues.length ? `${base}-formato-erro` : undefined}
          aria-invalid={formatIssues.length > 0}
          {...register(`networks.${platform}.format`)}
        >
          <option value="">Sugerido pela mídia: {FORMAT_LABEL[suggested]}</option>
          {formats.map((item) => (
            <option key={item} value={item}>
              {FORMAT_LABEL[item]}
            </option>
          ))}
        </Select>
        <FieldIssues id={`${base}-formato-erro`} messages={formatIssues} />
      </div>

      {customize && (
        <div className="space-y-1.5">
          <label htmlFor={`${base}-legenda`} className="block font-medium">
            Legenda no {label}
          </label>
          <TextArea
            id={`${base}-legenda`}
            placeholder="Vazio usa a legenda-base"
            aria-describedby={`${base}-legenda-contador ${captionIssues.length ? `${base}-legenda-erro` : ''}`.trim()}
            aria-invalid={captionIssues.length > 0}
            {...register(`networks.${platform}.caption`)}
          />
          <CharCounter
            id={`${base}-legenda-contador`}
            text={ownCaption ? network.caption : caption}
            limits={captionLimits([{ platform, format }])}
          />
          <FieldIssues id={`${base}-legenda-erro`} messages={captionIssues} />
        </div>
      )}

      {customize && COMMENT_RULES[platform] && (
        <div className="space-y-1.5">
          <label htmlFor={`${base}-comentario`} className="block font-medium">
            Primeiro comentário no {label}
          </label>
          <TextArea
            id={`${base}-comentario`}
            className="min-h-20"
            placeholder="Vazio usa o comentário-base"
            aria-describedby={`${base}-comentario-contador ${commentIssues.length ? `${base}-comentario-erro` : ''}`.trim()}
            aria-invalid={commentIssues.length > 0}
            {...register(`networks.${platform}.firstComment`)}
          />
          <CharCounter
            id={`${base}-comentario-contador`}
            text={network.firstComment}
            limits={commentLimits([platform])}
          />
          <FieldIssues id={`${base}-comentario-erro`} messages={commentIssues} />
        </div>
      )}

      {platform === 'INSTAGRAM' &&
        (supportsCollaborators(platform, format) ? (
          <CollaboratorsField ownUsernames={instagramUsernames} issues={collabIssues} />
        ) : (
          <>
            {collabRemoved && (
              <p role="status" className="flex gap-1.5 text-sm text-warning">
                <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                {COLLAB_MESSAGES.FORMAT_CHANGED}
              </p>
            )}
            <FieldIssues id={`${base}-colab-erro`} messages={collabIssues} />
          </>
        ))}

      {platform === 'FACEBOOK' && (
        // Sem colaboração no Facebook por integração nos formatos atuais (COL-05.3, tarefa 5).
        <p className="flex gap-1.5 text-sm text-muted-foreground">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            {COLLAB_MESSAGES.FACEBOOK_NOTE}
            {instagramCollab && ` ${COLLAB_MESSAGES.FACEBOOK_NOTE_WITH_INSTAGRAM}`}
          </span>
        </p>
      )}

      {platform === 'FACEBOOK' && (
        <div className="space-y-1.5">
          <label htmlFor={`${base}-link`} className="block font-medium">
            Link do post
          </label>
          <Input
            id={`${base}-link`}
            type="url"
            inputMode="url"
            placeholder="https://"
            {...register('networks.FACEBOOK.link')}
          />
        </div>
      )}

      {platform === 'TIKTOK' && (
        <>
          <div className="space-y-1.5">
            <label htmlFor={`${base}-privacidade`} className="block font-medium">
              Quem pode ver
            </label>
            <Select id={`${base}-privacidade`} {...register('networks.TIKTOK.privacy')}>
              <option value="">Escolha</option>
              {Object.entries(TIKTOK_PRIVACY).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {TIKTOK_TOGGLES.map(([name, text]) => (
              <label key={name} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  {...register(`networks.TIKTOK.${name}`)}
                />
                {text}
              </label>
            ))}
          </div>
        </>
      )}

      {platform === 'YOUTUBE' && (
        <>
          <div className="space-y-1.5">
            <label htmlFor={`${base}-titulo`} className="block font-medium">
              Título do vídeo
            </label>
            <Input id={`${base}-titulo`} maxLength={100} {...register('networks.YOUTUBE.title')} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={`${base}-privacidade`} className="block font-medium">
                Visibilidade
              </label>
              <Select id={`${base}-privacidade`} {...register('networks.YOUTUBE.privacy')}>
                <option value="">Escolha</option>
                {Object.entries(YOUTUBE_PRIVACY).map(([value, text]) => (
                  <option key={value} value={value}>
                    {text}
                  </option>
                ))}
              </Select>
            </div>
            <div className="space-y-1.5">
              <label htmlFor={`${base}-criancas`} className="block font-medium">
                Feito para crianças
              </label>
              <Select id={`${base}-criancas`} {...register('networks.YOUTUBE.madeForKids')}>
                <option value="">Escolha</option>
                <option value="sim">Sim</option>
                <option value="nao">Não</option>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`${base}-tags`} className="block font-medium">
              Tags
            </label>
            <Input
              id={`${base}-tags`}
              placeholder="separadas por vírgula"
              {...register('networks.YOUTUBE.tags')}
            />
          </div>
        </>
      )}

      <FieldIssues id={`${base}-opcoes-erro`} messages={optionIssues} />
    </>
  );
}
