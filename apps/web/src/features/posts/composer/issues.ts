import {
  commentPermissionIssue,
  effectiveComment,
  validateComment,
  validateTarget,
  type AssetDto,
  type PostIssue,
  type PostValidationTargetIssues,
  type SocialAccountDto,
  type SocialPlatform,
} from '@crmsociais/shared';
import type { ComposerTarget } from './composer-form';

/** Problemas de um destino, com o nome da conta para a lista do topo (CMP-04.6). */
export interface TargetIssues {
  accountId: string;
  accountName: string;
  platform: SocialPlatform;
  issues: PostIssue[];
}

/** Onde cada problema aparece no formulário. */
export type IssueSpot =
  'caption' | 'firstComment' | 'media' | 'format' | 'collaborators' | 'options' | 'other';

export function spotOf(field: string): IssueSpot {
  if (field === 'caption') return 'caption';
  if (field === 'firstComment') return 'firstComment';
  if (field === 'media' || field.startsWith('media[')) return 'media';
  if (field === 'format') return 'format';
  // Colaboradores (COL-01.2): os erros aparecem ao lado do campo, não no fim da aba.
  if (field.startsWith('options.collaborators')) return 'collaborators';
  if (field.startsWith('options')) return 'options';
  return 'other';
}

const asMedia = (item: AssetDto) => ({
  kind: item.kind,
  mime: item.mime,
  sizeBytes: item.sizeBytes,
  width: item.width,
  height: item.height,
  durationMs: item.durationMs,
});

/**
 * Validação ao vivo de cada destino com as mesmas regras do servidor (AGE-02.3): `validateTarget`,
 * `validateComment` e a permissão de comentar da conta (CMP-11.2, CMP-11.5).
 */
export function liveIssues(
  targets: readonly ComposerTarget[],
  base: { caption: string; firstComment: string; media: readonly AssetDto[] },
  accounts: readonly SocialAccountDto[],
): TargetIssues[] {
  const byId = new Map(accounts.map((account) => [account.id, account]));
  const media = base.media.map(asMedia);
  return targets.map((target) => {
    const account = byId.get(target.accountId);
    const issues = validateTarget({
      platform: target.platform,
      format: target.format,
      caption: target.captionOverride ?? base.caption,
      media,
      options: target.options,
      // O próprio @ da conta não pode ser colaborador (COL-01.2).
      account: { username: account?.username ?? null },
    });
    const comment = effectiveComment(
      target.platform,
      target.firstCommentOverride,
      base.firstComment.trim() ? base.firstComment : null,
    );
    issues.push(...validateComment(target.platform, comment));
    if (comment && account && !account.canComment) issues.push(commentPermissionIssue(target.platform));
    return {
      accountId: target.accountId,
      accountName: account?.name ?? 'Conta removida',
      platform: target.platform,
      issues,
    };
  });
}

/**
 * Junta os problemas do 422 `POST_VALIDATION_FAILED` aos da validação ao vivo, por destino e sem
 * repetir a mesma mensagem no mesmo campo (CMP-04.7).
 */
export function mergeIssues(
  live: readonly TargetIssues[],
  server: readonly PostValidationTargetIssues[],
  accounts: readonly SocialAccountDto[],
): TargetIssues[] {
  const result = live.map((entry) => ({ ...entry, issues: [...entry.issues] }));
  const byId = new Map(accounts.map((account) => [account.id, account]));
  for (const entry of server) {
    let target = result.find((item) => item.accountId === entry.accountId);
    if (!target) {
      const account = byId.get(entry.accountId);
      if (!account) continue;
      target = { accountId: account.id, accountName: account.name, platform: account.platform, issues: [] };
      result.push(target);
    }
    for (const issue of entry.issues) {
      const known = target.issues.some(
        (item) => item.field === issue.field && item.message === issue.message,
      );
      if (!known) target.issues.push(issue);
    }
  }
  return result;
}

/** Mensagens de um ponto do formulário, sem repetir (duas contas da mesma rede dão o mesmo texto). */
export function messagesAt(
  issues: readonly TargetIssues[],
  spot: IssueSpot,
  filter: (entry: TargetIssues) => boolean = () => true,
): string[] {
  const messages = issues
    .filter(filter)
    .flatMap((entry) => entry.issues.filter((issue) => spotOf(issue.field) === spot).map((i) => i.message));
  return [...new Set(messages)];
}

export const issueCount = (issues: readonly TargetIssues[]) =>
  issues.reduce((sum, entry) => sum + entry.issues.length, 0);
