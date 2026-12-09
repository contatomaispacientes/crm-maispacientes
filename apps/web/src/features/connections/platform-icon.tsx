import type { SocialPlatform } from '@crmsociais/shared';
import { cn } from '@/lib/utils';

/**
 * Marcas das redes desenhadas em traço único, na cor do texto (o lucide não traz logos). São
 * decorativas: o nome da rede sempre aparece em texto ao lado.
 */
const MARKS: Record<SocialPlatform, React.ReactNode> = {
  FACEBOOK: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M15 8h-1.5A2.5 2.5 0 0 0 11 10.5V21M8.5 13.5h6" />
    </>
  ),
  INSTAGRAM: (
    <>
      <rect x="3.5" y="3.5" width="17" height="17" rx="5" />
      <circle cx="12" cy="12" r="3.75" />
      <circle cx="17" cy="7" r="0.6" fill="currentColor" />
    </>
  ),
  TIKTOK: <path d="M14 3.5v11a3.5 3.5 0 1 1-3.5-3.5M14 3.5c.3 2.6 2 4.3 4.5 4.5" />,
  YOUTUBE: (
    <>
      <rect x="2.75" y="5.5" width="18.5" height="13" rx="4" />
      <path d="m10 9.25 4.75 2.75L10 14.75z" />
    </>
  ),
};

export function PlatformIcon({ platform, className }: { platform: SocialPlatform; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      className={cn('size-4 shrink-0', className)}
    >
      {MARKS[platform]}
    </svg>
  );
}
