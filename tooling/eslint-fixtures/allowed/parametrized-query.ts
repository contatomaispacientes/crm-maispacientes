// Deve passar: template tag do Prisma vira query parametrizada.
declare const prisma: {
  $queryRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
  $executeRaw(strings: TemplateStringsArray, ...values: unknown[]): Promise<number>;
};
declare const locationId: string;

export const rows = prisma.$queryRaw`SELECT id FROM assets WHERE location_id = ${locationId}::uuid`;
export const tenant = prisma.$executeRaw`SELECT set_config('app.location_id', ${locationId}, true)`;
