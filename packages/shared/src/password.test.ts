import { describe, expect, it } from 'vitest';
import { PASSWORD_MIN, validatePassword } from './password.js';

const email = 'gabriel.lima@maispacientes.com.br';

describe('[FND-05.10] política de senha', () => {
  it('[FND-05.10] exige no mínimo 12 caracteres', () => {
    expect(PASSWORD_MIN).toBe(12);
    expect(validatePassword('Curta-1234!', email)).toEqual(['TOO_SHORT']);
    expect(validatePassword('Exatamente12', email)).toEqual([]);
  });

  it('[FND-05.10] recusa senha que contém o e-mail inteiro', () => {
    expect(validatePassword(`x${email}x`, email)).toContain('CONTAINS_EMAIL');
  });

  it('[FND-05.10] recusa senha que contém a parte local do e-mail, sem diferenciar maiúsculas e acentos', () => {
    expect(validatePassword('Minha-GABRIEL.LIMA-2026', email)).toContain('CONTAINS_EMAIL');
    expect(validatePassword('jõão.silva-forte-2026', 'joao.silva@x.com')).toContain('CONTAINS_EMAIL');
  });

  it('[FND-05.10] parte local curta (menos de 4 caracteres) não bloqueia senhas comuns', () => {
    expect(validatePassword('ana-e-uma-senha-longa', 'ana@x.com')).toEqual([]);
  });

  it('[FND-05.10] pode acumular os dois problemas', () => {
    expect(validatePassword('joaosilva', 'joaosilva@x.com')).toEqual(['TOO_SHORT', 'CONTAINS_EMAIL']);
  });

  it('[FND-05.10] aceita senha forte que não contém o e-mail', () => {
    expect(validatePassword('cavalo correto bateria grampo', email)).toEqual([]);
  });
});
