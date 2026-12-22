import { Prisma } from '../../generated/prisma/client';

/**
 * Origem do post deduzida das colunas (ADR-028, CAT-03.6): a mesma precedência de `postOriginOf`
 * do shared (Publicado na rede > Fila > Recorrente > Importação CSV > Composer). O post nativo
 * (spec 15, ADR-031) vem de `posts.native`. `alias` é o apelido da tabela `posts` na consulta
 * (`Prisma.sql\`p\``); nada do cliente entra no SQL.
 */
export function postOriginSql(alias: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN ${alias}.native THEN 'NATIVE'
    WHEN ${alias}.queue_id IS NOT NULL THEN 'QUEUE'
    WHEN ${alias}.series_id IS NOT NULL THEN 'RECURRING'
    WHEN ${alias}.import_id IS NOT NULL THEN 'CSV'
    ELSE 'COMPOSER' END)`;
}
