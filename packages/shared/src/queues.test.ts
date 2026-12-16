import { describe, expect, it } from 'vitest';
import {
  describeQueueFrequency,
  minuteToTime,
  parseSlotOfWeek,
  pickQueueItem,
  type QueuePickInput,
  queueSlots,
  slotOfWeek,
  timeToMinute,
} from './queues.js';
import {
  QueueItemCreateBody,
  QueueItemUpdateBody,
  QueueOrderBody,
  QueueSettingsBody,
  QueueSettingsUpdateBody,
} from './schemas/queues.js';

const iso = (dates: Date[]) => dates.map((date) => date.toISOString());
const DAY = 86_400_000;
const at = (text: string) => new Date(text);

describe('[FIL-01.1] minuto da semana', () => {
  it('[FIL-01.1] segunda 00:00 é 0 e domingo 23:59 é 10079, ida e volta', () => {
    expect(slotOfWeek(1, 0)).toBe(0);
    expect(slotOfWeek(7, 1439)).toBe(10079);
    expect(slotOfWeek(3, 9 * 60 + 30)).toBe(2 * 1440 + 570);
    expect(parseSlotOfWeek(2 * 1440 + 570)).toEqual({ weekday: 3, minuteOfDay: 570 });
    expect(parseSlotOfWeek(10079)).toEqual({ weekday: 7, minuteOfDay: 1439 });
  });

  it('[FIL-01.1] recusa valores fora da semana', () => {
    expect(() => slotOfWeek(0, 0)).toThrow(RangeError);
    expect(() => slotOfWeek(8, 0)).toThrow(RangeError);
    expect(() => slotOfWeek(1, 1440)).toThrow(RangeError);
    expect(() => parseSlotOfWeek(10080)).toThrow(RangeError);
    expect(() => parseSlotOfWeek(-1)).toThrow(RangeError);
  });

  it('[FIL-01.1] HH:MM e resumo da frequência', () => {
    expect(minuteToTime(545)).toBe('09:05');
    expect(timeToMinute('18:30')).toBe(1110);
    expect(describeQueueFrequency(5)).toBe('5 publicações por semana');
    expect(describeQueueFrequency(1)).toBe('1 publicação por semana');
  });
});

describe('[FIL-03.1] horários da fila', () => {
  it('[FIL-03.1] instantes em ordem cronológica, mesmo com os horários fora de ordem', () => {
    // 04/01/2027 é segunda. Horários: quarta 18:00, segunda 09:00, segunda 08:00.
    const slots = [slotOfWeek(3, 18 * 60), slotOfWeek(1, 9 * 60), slotOfWeek(1, 8 * 60)];
    const result = queueSlots(slots, '2027-01-04', '2027-01-10', 'America/Sao_Paulo');
    expect(iso(result)).toEqual([
      '2027-01-04T11:00:00.000Z',
      '2027-01-04T12:00:00.000Z',
      '2027-01-06T21:00:00.000Z',
    ]);
  });

  it('[FIL-03.1] dias locais inclusivos e virada da semana (domingo → segunda)', () => {
    const slots = [slotOfWeek(7, 23 * 60 + 30), slotOfWeek(1, 0)];
    // De sábado 09/01 a segunda 11/01/2027.
    const result = queueSlots(slots, '2027-01-09', '2027-01-11', 'America/Sao_Paulo');
    expect(iso(result)).toEqual(['2027-01-11T02:30:00.000Z', '2027-01-11T03:00:00.000Z']);
  });

  it('[FIL-03.1] intervalo sem nenhum dia dos horários fica vazio', () => {
    expect(queueSlots([slotOfWeek(3, 600)], '2027-01-04', '2027-01-05', 'UTC')).toEqual([]);
  });
});

describe('[FIL-03.6] fuso da sub-conta e horário de verão', () => {
  const NY = 'America/New_York';

  it('[FIL-03.6] 09:00 continua 09:00 local quando o deslocamento muda (America/New_York)', () => {
    // O horário de verão começa no domingo 14/03/2027: de UTC−5 para UTC−4.
    const result = queueSlots([slotOfWeek(6, 9 * 60), slotOfWeek(1, 9 * 60)], '2027-03-13', '2027-03-15', NY);
    expect(iso(result)).toEqual(['2027-03-13T14:00:00.000Z', '2027-03-15T13:00:00.000Z']);
  });

  it('[FIL-03.6] hora que não existe no início do horário de verão avança, sem duplicar', () => {
    // 14/03/2027 é domingo: 02:00–02:59 não existe em Nova York.
    const result = queueSlots(
      [slotOfWeek(7, 2 * 60 + 30), slotOfWeek(7, 3 * 60)],
      '2027-03-14',
      '2027-03-14',
      NY,
    );
    expect(iso(result)).toEqual(['2027-03-14T07:00:00.000Z']);
  });

  it('[FIL-03.6] no fim do horário de verão o horário segue local', () => {
    // 07/11/2027 é domingo: volta a UTC−5.
    const result = queueSlots(
      [slotOfWeek(6, 10 * 60), slotOfWeek(7, 10 * 60)],
      '2027-11-06',
      '2027-11-07',
      NY,
    );
    expect(iso(result)).toEqual(['2027-11-06T14:00:00.000Z', '2027-11-07T15:00:00.000Z']);
  });
});

describe('[FIL-03.2] [FIL-03.3] item da vez', () => {
  const items = [
    { id: 'a', position: 0, createdAt: at('2027-01-01T00:00:00Z') },
    { id: 'b', position: 1, createdAt: at('2027-01-02T00:00:00Z') },
    { id: 'c', position: 2, createdAt: at('2027-01-03T00:00:00Z') },
  ];
  const slotAt = at('2027-03-01T12:00:00Z');
  const base = (over: Partial<QueuePickInput> = {}): QueuePickInput => ({
    items,
    uses: new Map(),
    slotAt,
    previousItemId: null,
    recycle: true,
    minRepeatDays: 30,
    prioritizeNew: true,
    ...over,
  });
  const usedLongAgo = (...ids: string[]) =>
    new Map(ids.map((id) => [id, [new Date(slotAt.getTime() - 100 * DAY)]] as const));

  it('[FIL-03.2] com "priorizar novos", o nunca usado mais recente primeiro', () => {
    expect(pickQueueItem(base())).toBe('c');
    expect(pickQueueItem(base({ uses: usedLongAgo('c') }))).toBe('b');
    expect(pickQueueItem(base({ uses: usedLongAgo('c', 'b'), previousItemId: 'c' }))).toBe('a');
  });

  it('[FIL-03.2] sem novos, o rodízio pela ordem a partir do anterior, em ciclo', () => {
    const uses = usedLongAgo('a', 'b', 'c');
    expect(pickQueueItem(base({ uses, previousItemId: 'a' }))).toBe('b');
    expect(pickQueueItem(base({ uses, previousItemId: 'c' }))).toBe('a');
    expect(pickQueueItem(base({ uses, previousItemId: null }))).toBe('a');
    // Anterior que saiu da fila: recomeça do início.
    expect(pickQueueItem(base({ uses, previousItemId: 'removido' }))).toBe('a');
  });

  it('[FIL-03.2] sem "priorizar novos", o rodízio vale também para os nunca usados', () => {
    expect(pickQueueItem(base({ prioritizeNew: false }))).toBe('a');
    expect(pickQueueItem(base({ prioritizeNew: false, previousItemId: 'a' }))).toBe('b');
  });

  it('[FIL-03.2] a ordem é a de position, não a da lista recebida', () => {
    const shuffled = [items[2]!, items[0]!, items[1]!];
    expect(pickQueueItem(base({ items: shuffled, prioritizeNew: false, previousItemId: 'b' }))).toBe('c');
  });

  it('[FIL-03.3] intervalo mínimo antes do horário', () => {
    const uses = new Map([
      ['a', [new Date(slotAt.getTime() - 100 * DAY)]],
      ['b', [new Date(slotAt.getTime() - 29 * DAY)]],
      ['c', [new Date(slotAt.getTime() - 100 * DAY)]],
    ]);
    expect(pickQueueItem(base({ uses, previousItemId: 'a' }))).toBe('c');
    // Exatamente no limite já pode.
    const atLimit = new Map([...uses, ['b', [new Date(slotAt.getTime() - 30 * DAY)]]]);
    expect(pickQueueItem(base({ uses: atLimit, previousItemId: 'a' }))).toBe('b');
  });

  it('[FIL-03.3] intervalo mínimo depois do horário (uso já planejado à frente)', () => {
    const uses = new Map([
      ['a', [new Date(slotAt.getTime() - 100 * DAY)]],
      ['b', [new Date(slotAt.getTime() + 10 * DAY)]],
      ['c', [new Date(slotAt.getTime() - 100 * DAY)]],
    ]);
    expect(pickQueueItem(base({ uses, previousItemId: 'a' }))).toBe('c');
  });

  it('[FIL-03.3] sem reciclar, item usado nunca mais', () => {
    const uses = usedLongAgo('a', 'c');
    expect(pickQueueItem(base({ uses, recycle: false, previousItemId: 'b' }))).toBe('b');
    expect(pickQueueItem(base({ uses: usedLongAgo('a', 'b', 'c'), recycle: false }))).toBeNull();
  });

  it('[FIL-03.4] nenhum elegível ou fila vazia → null', () => {
    const recent = new Map(items.map((item) => [item.id, [new Date(slotAt.getTime() - DAY)]] as const));
    expect(pickQueueItem(base({ uses: recent }))).toBeNull();
    expect(pickQueueItem(base({ items: [] }))).toBeNull();
  });

  it('[FIL-03.3][FIL-03.6] horário de verão: o semanal de 7 dias não fica vazio na semana da mudança', () => {
    // America/New_York: segunda 09:00 local antes (EST, 14:00Z) e depois (EDT, 13:00Z) de 14/03/2027.
    const [before, after] = queueSlots(
      [slotOfWeek(1, 9 * 60)],
      '2027-03-08',
      '2027-03-15',
      'America/New_York',
    );
    expect(iso([before!, after!])).toEqual(['2027-03-08T14:00:00.000Z', '2027-03-15T13:00:00.000Z']);
    const input = base({
      items: [items[0]!],
      uses: new Map([['a', [before!]]]),
      slotAt: after!,
      minRepeatDays: 7,
      prioritizeNew: false,
    });
    expect(pickQueueItem(input)).toBe('a');
    // A folga é de 1 h: um dia a menos continua recusado.
    expect(pickQueueItem({ ...input, slotAt: new Date(after!.getTime() - DAY) })).toBeNull();
    expect(
      pickQueueItem({ ...input, slotAt: new Date(before!.getTime() + 7 * DAY - 61 * 60_000) }),
    ).toBeNull();
  });

  it('[FIL-03.3] o mesmo item pode voltar sozinho se for o único elegível', () => {
    const uses = usedLongAgo('a', 'b', 'c');
    uses.set('b', [new Date(slotAt.getTime() - DAY)]);
    uses.set('c', [new Date(slotAt.getTime() - DAY)]);
    expect(pickQueueItem(base({ uses, previousItemId: 'a' }))).toBe('a');
  });
});

describe('[FIL-01.1] schemas da fila', () => {
  const valid = { name: 'Dicas de saúde', slots: [{ weekday: 1, time: '09:00' }] };

  it('[FIL-01.1] aplica os padrões: reciclar, 30 dias, priorizar novos', () => {
    expect(QueueSettingsBody.parse(valid)).toEqual({
      ...valid,
      recycle: true,
      minRepeatDays: 30,
      prioritizeNew: true,
    });
  });

  it('[FIL-01.1] recusa horário repetido, mais de 28, nenhum, hora inválida e campo extra', () => {
    const slot = { weekday: 2, time: '10:00' };
    expect(QueueSettingsBody.safeParse({ ...valid, slots: [slot, slot] }).success).toBe(false);
    expect(QueueSettingsBody.safeParse({ ...valid, slots: [] }).success).toBe(false);
    const many = Array.from({ length: 29 }, (_, i) => ({
      weekday: (i % 7) + 1,
      time: `${String(Math.floor(i / 7) + 8).padStart(2, '0')}:00`,
    }));
    expect(QueueSettingsBody.safeParse({ ...valid, slots: many }).success).toBe(false);
    expect(QueueSettingsBody.safeParse({ ...valid, slots: many.slice(0, 28) }).success).toBe(true);
    expect(QueueSettingsBody.safeParse({ ...valid, slots: [{ weekday: 1, time: '24:00' }] }).success).toBe(
      false,
    );
    expect(QueueSettingsBody.safeParse({ ...valid, slots: [{ weekday: 0, time: '09:00' }] }).success).toBe(
      false,
    );
    expect(QueueSettingsBody.safeParse({ ...valid, extra: 1 }).success).toBe(false);
  });

  it('[FIL-01.1] nome de 1 a 60 e intervalo de 7 a 365 dias', () => {
    expect(QueueSettingsBody.safeParse({ ...valid, name: '  ' }).success).toBe(false);
    expect(QueueSettingsBody.safeParse({ ...valid, name: 'x'.repeat(61) }).success).toBe(false);
    expect(QueueSettingsBody.safeParse({ ...valid, minRepeatDays: 6 }).success).toBe(false);
    expect(QueueSettingsBody.safeParse({ ...valid, minRepeatDays: 366 }).success).toBe(false);
    expect(QueueSettingsBody.safeParse({ ...valid, minRepeatDays: 365 }).success).toBe(true);
  });

  it('[FIL-01.1] PATCH exige ao menos um campo', () => {
    expect(QueueSettingsUpdateBody.safeParse({}).success).toBe(false);
    expect(QueueSettingsUpdateBody.safeParse({ recycle: false }).success).toBe(true);
    expect(QueueSettingsUpdateBody.safeParse({ recycle: false, outro: 1 }).success).toBe(false);
  });

  it('[FIL-02.1] item a partir de post, ordem sem repetição e conteúdo sem plannedAt', () => {
    const id = '0b9e8c3a-6a8e-4f7c-9a0e-1f2d3c4b5a69';
    expect(QueueItemCreateBody.parse({ fromPostId: id })).toEqual({ fromPostId: id, removeSource: false });
    expect(QueueOrderBody.safeParse({ itemIds: [id, id] }).success).toBe(false);
    expect(QueueOrderBody.safeParse({ itemIds: [id] }).success).toBe(true);
    expect(QueueItemUpdateBody.safeParse({ version: 1, caption: 'Oi' }).success).toBe(true);
    expect(QueueItemUpdateBody.safeParse({ version: 1, plannedAt: null }).success).toBe(false);
  });
});
