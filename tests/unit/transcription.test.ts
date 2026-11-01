import { describe, expect, it } from 'vitest';

import { modelFileName } from '@/lib/transcription/config';
import {
  buildFullText,
  isNoise,
  mergeSegments,
  parseWhisperJson,
  readSegments,
} from '@/lib/transcription/segments';

const whisper = (...items: Array<[number, number, string]>) => ({
  transcription: items.map(([from, to, text]) => ({ offsets: { from, to }, text })),
});

describe('parseWhisperJson', () => {
  it('переводит смещения в сегменты с ролью канала', () => {
    expect(parseWhisperJson(whisper([3000, 6400, ' Добрый день. ']), 'client')).toEqual([
      { speaker: 'client', startMs: 3000, endMs: 6400, text: 'Добрый день.' },
    ]);
  });

  it('выбрасывает титры-галлюцинации и пометки шума', () => {
    const segments = parseWhisperJson(
      whisper(
        [0, 2000, ' Субтитры сделал DimaTorzok'],
        [2000, 3000, ' [музыка]'],
        [3000, 4000, ' ...'],
        [4000, 5000, ' Продолжение следует...'],
        [5000, 7000, ' Алло, слушаю'],
      ),
      'manager',
    );
    expect(segments.map((s) => s.text)).toEqual(['Алло, слушаю']);
  });

  it('убирает тире смены реплики, но не дефисы в словах', () => {
    const [segment] = parseWhisperJson(
      whisper([0, 2000, ' -Добрый день. - Как-то так. — Ладно']),
      'client',
    );
    expect(segment?.text).toBe('Добрый день. Как-то так. Ладно');
  });

  it('склеивает подряд повторённую фразу', () => {
    const segments = parseWhisperJson(
      whisper([0, 1000, ' Да.'], [1500, 2500, ' Да.'], [9000, 9500, ' Да.']),
      'client',
    );
    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({ startMs: 0, endMs: 2500 });
  });
});

describe('mergeSegments', () => {
  it('сводит каналы по времени и сохраняет наложения', () => {
    const manager = [
      { speaker: 'manager' as const, startMs: 6800, endMs: 10400, text: 'Здравствуйте' },
      { speaker: 'manager' as const, startMs: 12000, endMs: 13000, text: 'Да' },
    ];
    const client = [
      { speaker: 'client' as const, startMs: 3000, endMs: 6400, text: 'Добрый день' },
      { speaker: 'client' as const, startMs: 12000, endMs: 12500, text: 'Ага' },
    ];
    const merged = mergeSegments(manager, client);
    expect(merged.map((s) => s.text)).toEqual(['Добрый день', 'Здравствуйте', 'Ага', 'Да']);
    expect(buildFullText(merged).split('\n')[0]).toBe('Клиент: Добрый день');
  });
});

describe('вспомогательное', () => {
  it('isNoise не трогает обычную речь', () => {
    expect(isNoise('Спасибо, до свидания')).toBe(false);
    expect(isNoise('—')).toBe(true);
  });

  it('readSegments отбрасывает мусор из JSON', () => {
    expect(readSegments(null)).toEqual([]);
    expect(readSegments([{ text: 'a', startMs: 1 }, { foo: 1 }])).toHaveLength(1);
  });

  it('modelFileName знает только квантованные модели из образа', () => {
    expect(modelFileName('base-q5')).toBe('ggml-base-q5_1.bin');
    expect(modelFileName('large-v3-turbo-q5')).toBe('ggml-large-v3-turbo-q5_0.bin');
    expect(() => modelFileName('large-v3')).toThrow();
  });
});
