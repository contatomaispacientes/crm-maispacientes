import { describe, expect, it } from 'vitest';
import { can, effectiveLocationRole, PERMISSIONS, type Permission } from './permissions.js';

// Cópia literal da matriz do design (docs/specs/00-fundacao/design.md, seção Permissões).
// Colunas: OWNER, ADMIN, MANAGER, EDITOR, VIEWER. MANAGER/EDITOR/VIEWER = MEMBER com esse papel na sub-conta.
const MATRIX: Record<Permission, [boolean, boolean, boolean, boolean, boolean]> = {
  LOCATIONS_MANAGE: [true, true, false, false, false],
  USERS_MANAGE: [true, true, false, false, false],
  USERS_MANAGE_OWNERS: [true, false, false, false, false],
  USERS_RESET_TOTP: [true, false, false, false, false],
  AUDIT_VIEW: [true, true, false, false, false],
  LOCATION_VIEW: [true, true, true, true, true],
  MEDIA_VIEW: [true, true, true, true, true],
  MEDIA_UPLOAD: [true, true, true, true, false],
  MEDIA_DELETE: [true, true, true, true, false],
  // Spec 01 (CON-04.5).
  SOCIAL_ACCOUNTS_VIEW: [true, true, true, true, true],
  SOCIAL_ACCOUNTS_MANAGE: [true, true, true, false, false],
  // Spec 02 (AGE-03.5).
  POSTS_VIEW: [true, true, true, true, true],
  POSTS_EDIT: [true, true, true, true, false],
  POSTS_PUBLISH: [true, true, true, false, false],
  // Spec 04 (MET-08.1).
  METRICS_VIEW: [true, true, true, true, true],
  // Spec 07 (REL-05.1).
  REPORTS_MANAGE: [true, true, true, false, false],
  // Spec 15 (HIS-01.7).
  HISTORY_IMPORT: [true, true, true, false, false],
};

describe('[AGE-03.5] permissões de posts', () => {
  const editor = { agencyRole: 'MEMBER' as const, locationRole: 'EDITOR' as const };
  const viewer = { agencyRole: 'MEMBER' as const, locationRole: 'VIEWER' as const };
  it('[AGE-03.5] EDITOR e VIEWER não agendam, publicam, cancelam nem tentam de novo', () => {
    expect(can(editor, 'POSTS_PUBLISH')).toBe(false);
    expect(can(viewer, 'POSTS_PUBLISH')).toBe(false);
  });
  it('[AGE-03.5] EDITOR edita rascunho; VIEWER só lê', () => {
    expect(can(editor, 'POSTS_EDIT')).toBe(true);
    expect(can(viewer, 'POSTS_EDIT')).toBe(false);
    expect(can(viewer, 'POSTS_VIEW')).toBe(true);
  });
});

const SUBJECTS = [
  { name: 'OWNER', subject: { agencyRole: 'OWNER' as const } },
  { name: 'ADMIN', subject: { agencyRole: 'ADMIN' as const } },
  { name: 'MANAGER', subject: { agencyRole: 'MEMBER' as const, locationRole: 'MANAGER' as const } },
  { name: 'EDITOR', subject: { agencyRole: 'MEMBER' as const, locationRole: 'EDITOR' as const } },
  { name: 'VIEWER', subject: { agencyRole: 'MEMBER' as const, locationRole: 'VIEWER' as const } },
];

describe('[FND-05.6] matriz de permissões', () => {
  it('[FND-05.6] a matriz do código tem exatamente as permissões do design', () => {
    expect(Object.keys(PERMISSIONS).sort()).toEqual(Object.keys(MATRIX).sort());
  });

  for (const [permission, row] of Object.entries(MATRIX) as [Permission, boolean[]][]) {
    SUBJECTS.forEach(({ name, subject }, i) => {
      it(`[FND-05.6] ${name} ${row[i] ? 'pode' : 'não pode'} ${permission}`, () => {
        expect(can(subject, permission)).toBe(row[i]);
      });
    });
  }

  it('[FND-05.6] MEMBER sem vínculo com a sub-conta não tem nenhuma permissão de sub-conta', () => {
    const member = { agencyRole: 'MEMBER' as const };
    expect(can(member, 'LOCATION_VIEW')).toBe(false);
    expect(can(member, 'MEDIA_VIEW')).toBe(false);
  });

  it('[FND-05.6] papel de sub-conta não concede permissão de agência', () => {
    const manager = { agencyRole: 'MEMBER' as const, locationRole: 'MANAGER' as const };
    expect(can(manager, 'USERS_MANAGE')).toBe(false);
    expect(can(manager, 'AUDIT_VIEW')).toBe(false);
  });
});

describe('[FND-05.6] papel efetivo na sub-conta', () => {
  it('[FND-05.6] OWNER e ADMIN atuam como MANAGER em qualquer sub-conta', () => {
    expect(effectiveLocationRole('OWNER', undefined)).toBe('MANAGER');
    expect(effectiveLocationRole('ADMIN', 'VIEWER')).toBe('MANAGER');
  });

  it('[FND-05.6] MEMBER usa o papel do vínculo, ou nenhum', () => {
    expect(effectiveLocationRole('MEMBER', 'EDITOR')).toBe('EDITOR');
    expect(effectiveLocationRole('MEMBER', undefined)).toBeNull();
  });
});

describe('[CON-04.5] permissões das contas conectadas', () => {
  it('[CON-04.5] todos os papéis veem; só MANAGER, OWNER e ADMIN gerenciam', () => {
    for (const { name, subject } of SUBJECTS) {
      expect(can(subject, 'SOCIAL_ACCOUNTS_VIEW'), name).toBe(true);
      expect(can(subject, 'SOCIAL_ACCOUNTS_MANAGE'), name).toBe(['OWNER', 'ADMIN', 'MANAGER'].includes(name));
    }
  });
});

describe('[REL-05.1] permissões dos relatórios', () => {
  it('[REL-05.1] todos os papéis veem as estatísticas; só MANAGER, OWNER e ADMIN configuram e enviam', () => {
    for (const { name, subject } of SUBJECTS) {
      expect(can(subject, 'METRICS_VIEW'), name).toBe(true);
      expect(can(subject, 'REPORTS_MANAGE'), name).toBe(['OWNER', 'ADMIN', 'MANAGER'].includes(name));
    }
  });

  it('[REL-05.1] MEMBER sem vínculo não configura o relatório', () => {
    expect(can({ agencyRole: 'MEMBER' }, 'REPORTS_MANAGE')).toBe(false);
  });
});

describe('[HIS-01.7] permissões da importação do histórico', () => {
  it('[HIS-01.7] só OWNER, ADMIN e MANAGER importam e cancelam; todos veem o andamento', () => {
    for (const { name, subject } of SUBJECTS) {
      expect(can(subject, 'HISTORY_IMPORT'), name).toBe(['OWNER', 'ADMIN', 'MANAGER'].includes(name));
      expect(can(subject, 'METRICS_VIEW'), name).toBe(true);
    }
    expect(can({ agencyRole: 'MEMBER' }, 'HISTORY_IMPORT')).toBe(false);
  });
});
