/**
 * O `contains` do Prisma parametriza o valor, mas `%`, `_` e `\` continuam sendo curingas do
 * LIKE. Com o escape, a busca é literal (FND-08.2).
 */
export const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');
