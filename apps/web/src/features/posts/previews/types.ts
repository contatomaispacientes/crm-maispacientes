import type {
  FacebookOptionsInput,
  PostFormat,
  TikTokOptionsInput,
  YouTubeOptionsInput,
} from '@crmsociais/shared';

/** Mídia do post como a prévia a mostra: URL pública do asset e as medidas (nulas se não medidas). */
export interface PreviewMedia {
  id: string;
  url: string;
  kind: 'IMAGE' | 'VIDEO';
  width: number | null;
  height: number | null;
}

/** Conta de destino: nome, @ (quando a rede tem) e avatar do storage do sistema. */
export interface PreviewAccount {
  name: string;
  username?: string | null;
  avatarUrl: string | null;
}

/** O que todo componente de rede recebe. `caption` já é a legenda efetiva (ajuste da rede ?? base). */
export interface NetworkPreviewProps<Options> {
  format: PostFormat;
  caption: string;
  account: PreviewAccount;
  media: readonly PreviewMedia[];
  options?: Partial<Options>;
}

export type InstagramPreviewProps = NetworkPreviewProps<Record<string, never>>;
export type FacebookPreviewProps = NetworkPreviewProps<FacebookOptionsInput>;
export type TikTokPreviewProps = NetworkPreviewProps<TikTokOptionsInput>;
export type YouTubePreviewProps = NetworkPreviewProps<YouTubeOptionsInput>;

interface TargetBase {
  /** Chave estável do destino na lista (o id da conta serve). */
  key: string;
  format: PostFormat;
  caption: string;
  account: PreviewAccount;
}

/** Um destino escolhido no composer, com as opções tipadas pela rede. */
export type PreviewTarget =
  | (TargetBase & { platform: 'INSTAGRAM'; options?: InstagramPreviewProps['options'] })
  | (TargetBase & { platform: 'FACEBOOK'; options?: FacebookPreviewProps['options'] })
  | (TargetBase & { platform: 'TIKTOK'; options?: TikTokPreviewProps['options'] })
  | (TargetBase & { platform: 'YOUTUBE'; options?: YouTubePreviewProps['options'] });
