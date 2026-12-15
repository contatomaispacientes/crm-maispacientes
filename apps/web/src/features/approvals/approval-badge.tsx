import { APPROVAL_STATUS_LABELS, type ApprovalStatus } from '@crmsociais/shared';
import { cn } from '@/lib/utils';
import { STATUS_TONE_CLASS, type StatusTone } from '@/features/posts/post-labels';

/** Tom do selo de cada status de aprovação; o texto sempre aparece (cor não é a única pista). */
export const APPROVAL_TONE: Readonly<Record<ApprovalStatus, StatusTone>> = {
  NONE: 'neutral',
  PENDING_INTERNAL: 'warning',
  PENDING_CLIENT: 'warning',
  CHANGES_REQUESTED: 'danger',
  APPROVED: 'success',
};

/**
 * Selo do status de aprovação (APR-02.5): "Aguardando aprovação", "Aguardando cliente",
 * "Ajuste pedido" ou "Aprovado". Post sem aprovação (`NONE`) não mostra nada (APR-01.2).
 */
export function ApprovalBadge({
  status,
  size = 'regular',
  className,
}: {
  status: ApprovalStatus | undefined;
  size?: 'compact' | 'regular';
  className?: string;
}) {
  if (!status || status === 'NONE') return null;
  return (
    <span
      data-approval={status}
      className={cn(
        'inline-flex items-center rounded-full font-medium whitespace-nowrap',
        size === 'compact' ? 'px-1 text-[0.6875rem] leading-4' : 'px-2 py-0.5 text-xs',
        STATUS_TONE_CLASS[APPROVAL_TONE[status]],
        className,
      )}
    >
      {APPROVAL_STATUS_LABELS[status]}
    </span>
  );
}
