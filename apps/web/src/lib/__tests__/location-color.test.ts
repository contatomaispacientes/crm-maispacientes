import { describe, expect, it } from 'vitest';
import { LOCATION_COLORS, locationColor, locationInitials } from '@/lib/location-color';

/** Ids que só diferem num dígito repetido, o pior caso para um hash fraco. */
const similarIds = Array.from({ length: 8 }, (_, i) => {
  const d = String(i + 1);
  return `${d.repeat(8)}-1111-4111-8111-111111111111`;
});

describe('identidade da sub-conta', () => {
  it('[FND-11.2] a mesma sub-conta tem sempre a mesma cor', () => {
    expect(locationColor(similarIds[0]!)).toBe(locationColor(similarIds[0]!));
  });

  it('[FND-11.2] ids parecidos não caem todos na mesma cor', () => {
    expect(new Set(similarIds.map(locationColor)).size).toBeGreaterThanOrEqual(4);
  });

  it('[FND-11.2] muitos ids usam a paleta inteira', () => {
    const ids = Array.from({ length: 200 }, () => crypto.randomUUID());
    expect(new Set(ids.map(locationColor)).size).toBe(LOCATION_COLORS.length);
  });

  it.each([
    ['Clínica Exemplo A', 'CA'],
    ['Clínica Exemplo B', 'CB'],
    ['Instituto da Pele', 'IP'],
    ['Dra. Marina Prado', 'MP'],
    ['OdontoVida', 'O'],
    ['Dr.', 'D'],
  ])('[FND-11.2] iniciais de "%s" = %s', (name, initials) => {
    expect(locationInitials(name)).toBe(initials);
  });
});
