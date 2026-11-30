// Deve falhar 2 vezes: Prisma.raw injeta texto sem parâmetro (ADR-004).
declare const Prisma: { raw(text: string): unknown };
declare const userInput: string;

export const viaDot = Prisma.raw(userInput);
export const viaBrackets = Prisma['raw'](userInput);
