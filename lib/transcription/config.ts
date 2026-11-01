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
  /** Начальная подсказка whisper: имена и термины, которые модель должна узнавать. */
  prompt: string;
};

const DEFAULT_PROMPT = 'Разговор менеджера компании Vin2win с клиентом.';

function intEnv(name: string, fallback: number, min = 1): number {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) && value >= min ? value : fallback;
}

export function transcriptionConfig(): TranscriptionConfig {
  return {
    enabled: process.env.TRANSCRIPTION_ENABLED === 'true',
    model: process.env.TRANSCRIPTION_MODEL || 'large-v3-turbo-q5',
    language: process.env.TRANSCRIPTION_LANGUAGE || 'ru',
    maxAttempts: intEnv('TRANSCRIPTION_MAX_ATTEMPTS', 3),
    managerChannel: process.env.TRANSCRIPTION_MANAGER_CHANNEL === 'left' ? 'left' : 'right',
    tempDir: process.env.TRANSCRIPTION_TEMP_DIR || '/var/tmp/vin2win-transcription',
    modelsDir: process.env.WHISPER_MODELS_DIR || '/opt/whisper/models',
    whisperBin: process.env.WHISPER_BIN || 'whisper-cli',
    threads: intEnv('TRANSCRIPTION_THREADS', 2),
    minFreeMb: intEnv('TRANSCRIPTION_MIN_FREE_MB', 1024, 0),
    prompt: process.env.TRANSCRIPTION_PROMPT ?? DEFAULT_PROMPT,
  };
}

/**
 * Имя модели в конфиге — короткое (`large-v3-turbo-q5`), файл — как его
 * публикует whisper.cpp. Малые модели квантуются в q5_1, крупные — в q5_0.
 * base/small на телефонном звуке 8 кГц выдают нечитаемый текст.
 */
const MODEL_FILES: Record<string, string> = {
  'base-q5': 'ggml-base-q5_1.bin',
  'small-q5': 'ggml-small-q5_1.bin',
  'medium-q5': 'ggml-medium-q5_0.bin',
  'large-v3-turbo-q5': 'ggml-large-v3-turbo-q5_0.bin',
};

export function modelFileName(model: string): string {
  const file = MODEL_FILES[model];
  if (!file) throw new Error(`Неподдерживаемая модель транскрибации: ${model}`);
  return file;
}
