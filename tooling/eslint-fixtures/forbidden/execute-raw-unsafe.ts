// Deve falhar: SQL montado como texto (ADR-004).
declare const prisma: { $executeRawUnsafe(query: string): Promise<number> };
declare const userInput: string;

export const affected = prisma.$executeRawUnsafe(`DELETE FROM assets WHERE id = '${userInput}'`);
