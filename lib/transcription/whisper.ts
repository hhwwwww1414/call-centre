import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { modelFileName, type TranscriptionConfig } from '@/lib/transcription/config';
import {
  mergeSegments,
  parseWhisperJson,
  type Speaker,
  type TranscriptSegment,
} from '@/lib/transcription/segments';

/** Код ошибки уходит в БД и в логи, поэтому сообщение — без URL и путей к секретам. */
export class TranscriptionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = true,
  ) {
    super(message);
    this.name = 'TranscriptionError';
  }
}

const VAD_MODEL = 'ggml-silero-v5.1.2.bin';

function run(
  file: string,
  args: string[],
  { timeoutMs, signal, code }: { timeoutMs: number; signal: AbortSignal; code: string },
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: timeoutMs, signal, maxBuffer: 16 * 1024 * 1024, killSignal: 'SIGKILL' },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if (signal.aborted) return reject(new TranscriptionError('ABORTED', 'обработка прервана'));
        const timedOut = (err as NodeJS.ErrnoException & { killed?: boolean }).killed;
        const tail = String(stderr).trim().split('\n').slice(-3).join(' ').slice(0, 300);
        reject(
          new TranscriptionError(
            timedOut ? `${code}_TIMEOUT` : code,
            `${path.basename(file)}: ${timedOut ? 'превышено время' : tail || err.message}`,
          ),
        );
      },
    );
  });
}

export type AudioInfo = { channels: number; durationSec: number };

export async function probeAudio(file: string, signal: AbortSignal): Promise<AudioInfo> {
  const out = await run(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=channels:format=duration', '-of', 'json', file],
    { timeoutMs: 60_000, signal, code: 'PROBE_FAILED' },
  );
  const json = JSON.parse(out) as {
    streams?: Array<{ channels?: number }>;
    format?: { duration?: string };
  };
  const channels = json.streams?.[0]?.channels ?? 0;
  const durationSec = Number(json.format?.duration ?? 0);
  if (!channels) throw new TranscriptionError('PROBE_FAILED', 'в файле нет аудиодорожки', false);
  return { channels, durationSec: Number.isFinite(durationSec) ? durationSec : 0 };
}

/** Один канал (или моно-микс) в 16 кГц PCM — формат, который ждёт whisper.cpp. */
async function extractChannel(
  input: string,
  output: string,
  channel: 0 | 1 | null,
  signal: AbortSignal,
): Promise<void> {
  const filter = channel === null ? ['-ac', '1'] : ['-af', `pan=mono|c0=c${channel}`];
  await run(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-y',
      '-i',
      input,
      ...filter,
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      output,
    ],
    { timeoutMs: 5 * 60_000, signal, code: 'FFMPEG_FAILED' },
  );
}

async function recognize(
  wav: string,
  speaker: Speaker,
  config: TranscriptionConfig,
  durationSec: number,
  signal: AbortSignal,
): Promise<TranscriptSegment[]> {
  const prefix = wav.replace(/\.wav$/, '');
  await run(
    config.whisperBin,
    [
      '-m',
      path.join(config.modelsDir, modelFileName(config.model)),
      '-l',
      config.language,
      '-t',
      String(config.threads),
      '-np',
      '-oj',
      '-of',
      prefix,
      // VAD отрезает тишину до распознавания: в стерео канал молчит, пока
      // говорит собеседник, и без VAD whisper заполняет паузы выдумками
      '--vad',
      '-vm',
      path.join(config.modelsDir, VAD_MODEL),
      // Подсказка задаёт словарь: без неё название компании пишется как
      // «Винтурин». Контекст (-mc) не обнуляем — иначе подсказка теряется
      ...(config.prompt ? ['--prompt', config.prompt] : []),
      wav,
    ],
    {
      // large-v3-turbo на 2 vCPU — порядка 2–3× длительности канала
      timeoutMs: Math.ceil(Math.max(15 * 60_000, durationSec * 10_000)),
      signal,
      code: 'WHISPER_FAILED',
    },
  );
  const json = JSON.parse(await readFile(`${prefix}.json`, 'utf8'));
  return parseWhisperJson(json, speaker);
}

/**
 * Стерео SIPUNI: в каналах разные участники — распознаём их по отдельности
 * и сводим по времени. Моно — один поток без ролей (диаризации нет).
 */
export async function transcribeFile(
  input: string,
  workDir: string,
  info: AudioInfo,
  config: TranscriptionConfig,
  signal: AbortSignal,
): Promise<TranscriptSegment[]> {
  if (info.channels < 2) {
    const wav = path.join(workDir, 'mono.wav');
    await extractChannel(input, wav, null, signal);
    return recognize(wav, 'unknown', config, info.durationSec, signal);
  }

  const managerIndex = config.managerChannel === 'left' ? 0 : 1;
  const channels: Array<{ index: 0 | 1; speaker: Speaker }> = [
    { index: 0, speaker: managerIndex === 0 ? 'manager' : 'client' },
    { index: 1, speaker: managerIndex === 1 ? 'manager' : 'client' },
  ];
  const results: TranscriptSegment[][] = [];
  // Строго по очереди: два whisper параллельно на 2 vCPU только мешают друг другу
  for (const { index, speaker } of channels) {
    const wav = path.join(workDir, `channel-${index}.wav`);
    await extractChannel(input, wav, index, signal);
    results.push(await recognize(wav, speaker, config, info.durationSec, signal));
  }
  return mergeSegments(...results);
}
