import type { CollabFilter } from '@crmsociais/shared';
import { Prisma } from '../../generated/prisma/client';

/**
 * Lista `jsonb` dos colaboradores do destino `alias` (`Prisma.sql\`t\``), vazia quando ausente.
 * Nada do cliente entra no SQL (ADR-004).
 */
export function collaboratorsSql(alias: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE WHEN jsonb_typeof(${alias}.options->'collaborators') = 'array'
    THEN ${alias}.options->'collaborators' ELSE '[]'::jsonb END)`;
}

/** O destino `alias` tem colaboradores. */
export function hasCollaboratorsSql(alias: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`jsonb_array_length(${collaboratorsSql(alias)}) > 0`;
}

/**
 * Filtro "Em colaboração" (COL-04.2) sobre `posts p`: `yes` = algum destino não cancelado com
 * colaboradores; `no` = nenhum. O valor vem de um `z.enum` e escolhe entre dois fragmentos fixos.
 */
export function postCollabFilterSql(filter: CollabFilter, post: Prisma.Sql): Prisma.Sql {
  const exists = Prisma.sql`EXISTS (
    SELECT 1 FROM post_targets ct
    WHERE ct.post_id = ${post}.id AND ct.location_id = ${post}.location_id AND ct.status <> 'CANCELED'
      AND ${hasCollaboratorsSql(Prisma.sql`ct`)}
  )`;
  return filter === 'yes' ? exists : Prisma.sql`NOT ${exists}`;
}
