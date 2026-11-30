// Garante que as regras de segurança do ESLint continuam valendo (FND-08.3, FND-06.6).
// Cada fixture em tooling/eslint-fixtures/ declara o que precisa acontecer quando for linted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { ESLint } from 'eslint';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(root, 'tooling', 'eslint-fixtures');
// ignore: false porque as fixtures ficam fora do lint normal do projeto.
const eslint = new ESLint({ cwd: root, ignore: false });

async function ruleIdsFor(relativePath) {
  const [result] = await eslint.lintFiles([path.join(fixtures, relativePath)]);
  assert.ok(result, `fixture não encontrada: ${relativePath}`);
  const fatal = result.messages.filter((m) => m.fatal);
  assert.deepEqual(fatal, [], `erro de parse em ${relativePath}`);
  return result.messages.map((m) => m.ruleId);
}

function count(ids, ruleId) {
  return ids.filter((id) => id === ruleId).length;
}

test('[FND-08.3] $queryRawUnsafe é proibido', async () => {
  const ids = await ruleIdsFor('forbidden/query-raw-unsafe.ts');
  assert.equal(count(ids, 'no-restricted-properties'), 1);
});

test('[FND-08.3] $executeRawUnsafe é proibido', async () => {
  const ids = await ruleIdsFor('forbidden/execute-raw-unsafe.ts');
  assert.equal(count(ids, 'no-restricted-properties'), 1);
});

test('[FND-08.3] Unsafe por colchetes e por desestruturação também é proibido', async () => {
  const ids = await ruleIdsFor('forbidden/raw-unsafe-indirect.ts');
  assert.equal(count(ids, 'no-restricted-properties'), 3);
});

test('[FND-08.3] Prisma.raw é proibido, com ponto ou colchetes', async () => {
  const ids = await ruleIdsFor('forbidden/prisma-raw.ts');
  assert.equal(count(ids, 'no-restricted-syntax'), 2);
});

test('[FND-08.3] $queryRaw e $executeRaw com template tag são permitidos', async () => {
  const ids = await ruleIdsFor('allowed/parametrized-query.ts');
  assert.deepEqual(ids, []);
});

test('[FND-06.6] cliente de sistema não pode ser importado fora do scheduler', async () => {
  const ids = await ruleIdsFor('apps/server/src/modules/media/uses-system-client.ts');
  assert.equal(count(ids, 'no-restricted-imports'), 2);
});

test('[FND-06.6] cliente de sistema pode ser importado em modules/scheduling', async () => {
  const ids = await ruleIdsFor('apps/server/src/modules/scheduling/uses-system-client.ts');
  assert.deepEqual(ids, []);
});

test('[FND-06.6] cliente de sistema pode ser importado em modules/health', async () => {
  const ids = await ruleIdsFor('apps/server/src/modules/health/uses-system-client.ts');
  assert.deepEqual(ids, []);
});
