import type { CalendarItem, SocialAccountDto } from '@crmsociais/shared';
import { ScheduleDialog } from '../composer/schedule-dialog';

/**
 * "Mover para…" (CMP-09.6): o reagendamento do arrastar sem mouse. Reaproveita o modal de agendar
 * (mês pequeno, hora em 24 h, fuso e aviso de conflito); confirmar segue o mesmo caminho do soltar.
 */
export function MoveDialog({
  item,
  locationId,
  timeZone,
  accounts,
  onOpenChange,
  onConfirm,
}: {
  item: CalendarItem;
  locationId: string;
  timeZone: string;
  accounts: readonly Pick<SocialAccountDto, 'id' | 'name'>[];
  onOpenChange: (open: boolean) => void;
  onConfirm: (at: string) => void;
}) {
  const accountIds = [
    ...new Set(item.targets.filter((target) => target.status !== 'CANCELED').map((t) => t.accountId)),
  ];
  return (
    <ScheduleDialog
      open
      onOpenChange={onOpenChange}
      title="Mover post"
      description="Novo dia e horário para todas as contas que ainda não publicaram."
      locationId={locationId}
      timeZone={timeZone}
      initial={item.at}
      accountIds={accountIds}
      accounts={accounts}
      excludePostId={item.id}
      pending={false}
      onConfirm={onConfirm}
    />
  );
}
