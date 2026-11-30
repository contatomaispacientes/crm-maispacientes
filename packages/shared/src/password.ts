/** FND-05.10 */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 200;

export type PasswordProblem = 'TOO_SHORT' | 'CONTAINS_EMAIL';

export const passwordProblemLabels: Record<PasswordProblem, string> = {
  TOO_SHORT: `Use pelo menos ${PASSWORD_MIN} caracteres`,
  CONTAINS_EMAIL: 'Não use o seu e-mail na senha',
};

/** Minúsculas e sem acentos, para comparar "Gabriel" com "gabriel" e "João" com "joao". */
const plain = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** Parte local do e-mail só conta a partir de 4 caracteres, para não bloquear senhas por "ana". */
const MIN_LOCAL_PART = 4;

/**
 * Política de senha (FND-05.10). O web usa enquanto a pessoa digita e a API repete sempre
 * (erro `PASSWORD_POLICY` com os motivos). O tamanho máximo fica no schema.
 */
export function validatePassword(password: string, email: string): PasswordProblem[] {
  const problems: PasswordProblem[] = [];
  if ([...password].length < PASSWORD_MIN) problems.push('TOO_SHORT');

  const pw = plain(password);
  const fullEmail = plain(email.trim());
  const localPart = fullEmail.split('@')[0] ?? '';
  const containsEmail =
    (fullEmail.length > 0 && pw.includes(fullEmail)) ||
    (localPart.length >= MIN_LOCAL_PART && pw.includes(localPart));
  if (containsEmail) problems.push('CONTAINS_EMAIL');

  return problems;
}
