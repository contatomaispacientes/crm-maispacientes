/**
 * Dados do controlador exibidos nas páginas públicas (privacidade, termos, exclusão de dados).
 *
 * Tudo que ainda não sabemos fica como `[[PREENCHER: ...]]`. Enquanto houver marcador, as páginas
 * mostram o texto dele em destaque, para o dono ver o que falta. Preencha antes de enviar o app
 * para a revisão das redes (Meta, TikTok, Google).
 */
export const LEGAL_INFO = {
  /** Nome comercial da agência, como aparece no sistema. */
  tradeName: 'Mais Pacientes',
  legalName: '[[PREENCHER: razão social da agência]]',
  cnpj: '[[PREENCHER: CNPJ da agência]]',
  address: '[[PREENCHER: endereço completo da sede (rua, número, bairro, cidade/UF, CEP)]]',
  /** Canal único para privacidade, direitos do titular e exclusão de dados. */
  privacyEmail: '[[PREENCHER: e-mail de contato de privacidade e exclusão de dados]]',
  /** Encarregado pelo tratamento de dados pessoais (LGPD, art. 41). */
  dpoName: '[[PREENCHER: nome do encarregado de dados (DPO)]]',
  /** Cidade e UF do foro dos Termos de Uso. */
  forumCity: '[[PREENCHER: cidade/UF do foro]]',
  /** Nome do app como aparece nas configurações do Facebook, Instagram, TikTok e Google. */
  platformAppName: '[[PREENCHER: nome do app cadastrado na Meta, TikTok e Google]]',
  siteUrl: 'https://crmsociais.maispacientes.ia.br',
  /** Data de vigência das três páginas. Mude quando o texto mudar. */
  effectiveDate: '17/12/2026',
} as const;

export type LegalField = keyof typeof LEGAL_INFO;

const MARKER = '[[PREENCHER:';

export function isPending(value: string): boolean {
  return value.startsWith(MARKER);
}

/** Campos ainda com marcador; as páginas mostram um aviso enquanto a lista não estiver vazia. */
export const PENDING_FIELDS = (Object.keys(LEGAL_INFO) as LegalField[]).filter((key) =>
  isPending(LEGAL_INFO[key]),
);

/** Prazo para responder aos pedidos do titular e de exclusão completa. */
export const REQUEST_DEADLINE_DAYS = 15;
/** Prazo para apagar os dados de um cliente depois do fim do contrato. */
export const END_OF_CONTRACT_DELETION_DAYS = 90;
/** Retenção das cópias de segurança do banco (infra/backup, BACKUP_RETENTION_DAYS). */
export const BACKUP_RETENTION_DAYS = 30;

export const LEGAL_LINKS = [
  { to: '/privacidade', label: 'Privacidade' },
  { to: '/termos', label: 'Termos de uso' },
  { to: '/exclusao-de-dados', label: 'Exclusão de dados' },
] as const;
