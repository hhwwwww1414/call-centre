/**
 * Сегменты расшифровки: разбор вывода whisper.cpp и сборка общего диалога.
 * Чистые функции — без файлов и процессов, чтобы покрыть тестами.
 */
export type Speaker = 'manager' | 'client' | 'unknown';

export type TranscriptSegment = {
  speaker: Speaker;
  startMs: number;
  endMs: number;
  text: string;
};

type WhisperJson = {
  transcription?: Array<{ offsets?: { from?: number; to?: number }; text?: string }>;
};

/**
 * Whisper, обученный на субтитрах, на тишине и шуме «досочиняет» титры.
 * В стерео это особенно заметно: пока говорит один, канал второго молчит.
 */
const HALLUCINATIONS = [
  /субтитр/i,
  /продолжение следует/i,
  /спасибо за просмотр/i,
  /подписывайтесь на канал/i,
  /dimatorzok/i,
  /редактор субтитров/i,
];

function cleanText(text: string): string {
  return (
    text
      .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ') // [музыка], (смех), *шум*
      // Тире смены реплики как в субтитрах: «-Добрый день. -Добрый день.»
      .replace(/(^|\s)[-–—]\s*(?=\S)/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

export function isNoise(text: string): boolean {
  if (!/[\p{L}\p{N}]/u.test(text)) return true;
  return HALLUCINATIONS.some((pattern) => pattern.test(text));
}

export function parseWhisperJson(json: WhisperJson, speaker: Speaker): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  for (const item of json.transcription ?? []) {
    const text = cleanText(item.text ?? '');
    if (!text || isNoise(text)) continue;
    const startMs = Math.max(0, Math.round(item.offsets?.from ?? 0));
    const endMs = Math.max(startMs, Math.round(item.offsets?.to ?? startMs));
    const previous = segments.at(-1);
    // Whisper иногда повторяет одну фразу подряд — оставляем одну
    if (previous && previous.text === text && startMs - previous.endMs < 2000) {
      previous.endMs = endMs;
      continue;
    }
    segments.push({ speaker, startMs, endMs, text });
  }
  return segments;
}

/** Хронологический диалог. Наложения голосов допустимы — ничего не выкидываем. */
export function mergeSegments(...channels: TranscriptSegment[][]): TranscriptSegment[] {
  return channels.flat().sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

const SPEAKER_LABEL: Record<Speaker, string> = {
  manager: 'Менеджер',
  client: 'Клиент',
  unknown: 'Собеседник',
};

/** Текст для поиска и копирования; показывать в интерфейсе надо сегменты. */
export function buildFullText(segments: TranscriptSegment[]): string {
  return segments.map((s) => `${SPEAKER_LABEL[s.speaker]}: ${s.text}`).join('\n');
}

export function readSegments(value: unknown): TranscriptSegment[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is TranscriptSegment =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as TranscriptSegment).text === 'string' &&
      typeof (item as TranscriptSegment).startMs === 'number',
  );
}
