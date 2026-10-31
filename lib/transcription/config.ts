/**
 * Настройки транскрибации (docs/CALL_TRANSCRIPTION.md, раздел 8). Читаются
 * при каждом вызове: web и воркер — разные процессы с одним .env.
 */
export const TRANSCRIPTION_QUEUE = 'call-transcription';
export const TRANSCRIPTION_PROVIDER = 'whisper.cpp';

export type TranscriptStatus = 'PENDING' | 'PROCESSING' | 'READY' | 'FAILED';
export type ManagerChannel = 'left' | 'right';

export type TranscriptionConfig = {
  enabled: boolean;
  model: string;
  language: string;
  maxAttempts: number;
  managerChannel: ManagerChannel;
  tempDir: string;
  /** Каталог с ggml-моделями whisper.cpp внутри образа воркера. */
  modelsDir: string;
  whisperBin: string;
  threads: number;
  minFreeMb: number;
};

function intEnv(name: string, fallback: number, min = 1): number {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value >= min ? value : fallback;
}

export function transcriptionConfig(): TranscriptionConfig {
  return {
    enabled: process.env.TRANSCRIPTION_ENABLED === 'true',
    model: process.env.TRANSCRIPTION_MODEL || 'base-q5',
    language: process.env.TRANSCRIPTION_LANGUAGE || 'ru',
    maxAttempts: intEnv('TRANSCRIPTION_MAX_ATTEMPTS', 3),
    managerChannel: process.env.TRANSCRIPTION_MANAGER_CHANNEL === 'left' ? 'left' : 'right',
    tempDir: process.env.TRANSCRIPTION_TEMP_DIR || '/var/tmp/vin2win-transcription',
    modelsDir: process.env.WHISPER_MODELS_DIR || '/opt/whisper/models',
    whisperBin: process.env.WHISPER_BIN || 'whisper-cli',
    threads: intEnv('TRANSCRIPTION_THREADS', 2),
    minFreeMb: intEnv('TRANSCRIPTION_MIN_FREE_MB', 1024, 0),
  };
}

/**
 * Имя модели в конфиге — короткое (`base-q5`), файл — как его публикует
 * whisper.cpp (`ggml-base-q5_1.bin`).
 */
export function modelFileName(model: string): string {
  const match = /^(tiny|base|small)-q5$/.exec(model);
  if (!match) throw new Error(`Неподдерживаемая модель транскрибации: ${model}`);
  return `ggml-${match[1]}-q5_1.bin`;
}
