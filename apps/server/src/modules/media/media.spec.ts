import { AssetSortEnum } from '@crmsociais/shared';
import { describe, expect, it } from 'vitest';
import { ASSET_ORDER_BY } from './asset-sort';
import { sanitizeFileName } from './file-name';

describe('[FND-08.2] ordenação da mídia', () => {
  it('[FND-08.2] cada valor do enum tem um orderBy fixo com desempate por id', () => {
    expect(Object.keys(ASSET_ORDER_BY).sort()).toEqual([...AssetSortEnum.options].sort());
    for (const orderBy of Object.values(ASSET_ORDER_BY)) {
      expect(Object.keys(orderBy.at(-1)!)).toEqual(['id']);
    }
  });
});

describe('[FND-09.1] nome do arquivo só para exibição', () => {
  it.each([
    ['foto da fachada.jpg', 'foto da fachada.jpg'],
    ['../../etc/passwd', 'passwd'],
    ['C:\\Users\\ana\\foto.png', 'foto.png'],
    ['linha1\r\nlinha2.pdf', 'linha1linha2.pdf'],
    ['gpj.\u202Eexe', 'gpj.exe'],
    ['pasta/', 'arquivo'],
    ['..', 'arquivo'],
  ])('[FND-09.1] %j vira %j', (input, expected) => {
    expect(sanitizeFileName(input)).toBe(expected);
  });
});
