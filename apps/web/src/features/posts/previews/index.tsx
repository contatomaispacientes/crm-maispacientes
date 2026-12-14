import { useState } from 'react';
import { PLATFORM_LABELS, type SocialPlatform } from '@crmsociais/shared';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PlatformIcon } from '@/features/connections/platform-icon';
import { FacebookPreview } from './facebook';
import { InstagramPreview } from './instagram';
import { TikTokPreview } from './tiktok';
import type { PreviewMedia, PreviewTarget } from './types';
import { YouTubePreview } from './youtube';

export type { PreviewAccount, PreviewMedia, PreviewTarget } from './types';
export { PreviewLayout } from './preview-layout';

const ORDER: readonly SocialPlatform[] = ['INSTAGRAM', 'FACEBOOK', 'TIKTOK', 'YOUTUBE'];

/** Prévia de um destino na rede dele. */
export function TargetPreview({ target, media }: { target: PreviewTarget; media: readonly PreviewMedia[] }) {
  const common = { format: target.format, caption: target.caption, account: target.account, media };
  switch (target.platform) {
    case 'INSTAGRAM':
      return <InstagramPreview {...common} options={target.options} />;
    case 'FACEBOOK':
      return <FacebookPreview {...common} options={target.options} />;
    case 'TIKTOK':
      return <TikTokPreview {...common} options={target.options} />;
    case 'YOUTUBE':
      return <YouTubePreview {...common} options={target.options} />;
  }
}

export interface PostPreviewsProps {
  /** Destinos escolhidos, cada um com a legenda efetiva, o formato e as opções da sua rede. */
  targets: readonly PreviewTarget[];
  /** Mídias do post, na ordem. */
  media: readonly PreviewMedia[];
  className?: string;
}

/**
 * Abas por rede com a prévia de cada destino escolhido (CMP-05.1). Componente puro: recebe o estado
 * do formulário e se atualiza a cada mudança, sem consulta (CMP-05.3).
 */
export function PostPreviews({ targets, media, className }: PostPreviewsProps) {
  const platforms = ORDER.filter((platform) => targets.some((t) => t.platform === platform));
  const [chosen, setChosen] = useState<SocialPlatform | null>(null);

  if (platforms.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
        Escolha uma conta para ver a prévia.
      </p>
    );
  }

  const active = chosen && platforms.includes(chosen) ? chosen : platforms[0];
  return (
    <Tabs value={active} onValueChange={(value) => setChosen(value as SocialPlatform)} className={className}>
      <TabsList aria-label="Prévia por rede">
        {platforms.map((platform) => (
          <TabsTrigger key={platform} value={platform}>
            <PlatformIcon platform={platform} />
            {PLATFORM_LABELS[platform]}
          </TabsTrigger>
        ))}
      </TabsList>
      {platforms.map((platform) => (
        <TabsContent key={platform} value={platform} className="space-y-6">
          {targets
            .filter((target) => target.platform === platform)
            .map((target) => (
              <TargetPreview key={target.key} target={target} media={media} />
            ))}
        </TabsContent>
      ))}
    </Tabs>
  );
}
