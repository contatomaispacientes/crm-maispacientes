// Deve falhar: SQL montado como texto (ADR-004).
declare const prisma: { $queryRawUnsafe(query: string): Promise<unknown> };
declare const userInput: string;

export const rows = prisma.$queryRawUnsafe(`SELECT * FROM assets WHERE file_name = '${userInput}'`);
