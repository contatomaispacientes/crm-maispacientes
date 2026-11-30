// Deve falhar 3 vezes: as formas indiretas de chegar às APIs Unsafe (ADR-004).
declare const prisma: {
  $queryRawUnsafe(query: string): Promise<unknown>;
  $executeRawUnsafe(query: string): Promise<number>;
};
declare const userInput: string;

export const viaBrackets = prisma['$queryRawUnsafe'](userInput);

const { $executeRawUnsafe, $queryRawUnsafe } = prisma;
export const viaDestructuring = [$executeRawUnsafe(userInput), $queryRawUnsafe(userInput)];
