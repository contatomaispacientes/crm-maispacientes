/**
 * Dados do controlador exibidos nas páginas públicas (privacidade, termos, exclusão de dados).
 * Preencha antes de enviar o app para revisão das redes: hoje são marcadores.
 */
export const CONTATO_PRIVACIDADE = '[definir e-mail]';
export const RAZAO_SOCIAL = '[definir razão social]';
export const CNPJ = '[definir CNPJ]';

export const ULTIMA_ATUALIZACAO = '14/12/2026';

export const LEGAL_LINKS = [
  { to: '/privacidade', label: 'Privacidade' },
  { to: '/termos', label: 'Termos de uso' },
  { to: '/exclusao-de-dados', label: 'Exclusão de dados' },
] as const;
