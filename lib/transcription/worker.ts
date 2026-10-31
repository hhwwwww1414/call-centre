import { mkdir, mkdtemp, readdir, rm, stat, statfs } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { CallStatus, type Prisma } from '@prisma/client';
import type { Job, PgBoss } from 'pg-boss';

import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { downloadObject } from '@/lib/storage/s3';
import {
  TRANSCRIPTION_PROVIDER,
  TRANSCRIPTION_QUEUE,
  transcriptionConfig,
  type TranscriptionConfig,
} from '@/lib/transcription/config';
import {
  enqueueTranscription,
  getBoss,
  isTranscribable,
  notifyCallUpdated,
  type TranscriptionJob,
} from '@/lib/transcription/queue';
import { buildFullText } from '@/lib/transcription/segments';
import { probeAudio, transcribeFile, TranscriptionError } from '@/lib/transcription/whisper';

const IDLE_POLL_MS = 5_000;
const LOW_DISK_PAUSE_MS = 5 * 60_000;
const RECONCILE_INTERVAL_MS = 5 * 60_000;
const TEMP_MAX_AGE_MS = 24 * 3_600_000;
const STALE_PROCESSING_MS = 3_600_000;
/** Сверка подхватывает только свежие звонки: историю ставит отдельная команда. */
const RECONCILE_WINDOW_MS = 6 * 3_600_000;

/**
 * Однопоточный воркер: одна запись за раз (docs/CALL_TRANSCRIPTION.md, 7).
 * Задания берём сами через fetch, а не через work(): так перед каждым
 * заданием можно проверить свободное место и не брать работу, если его нет.
 */
export class TranscriptionWorker {
  private stopping = false;
  private current: AbortController | null = null;
  private currentJob: Job<TranscriptionJob> | null = null;
  private timers: NodeJS.Timeout[] = [];
  private boss!: PgBoss;
  private readonly config: TranscriptionConfig = transcriptionConfig();

  async start(): Promise<void> {
    await mkdir(this.config.tempDir, { recursive: true, mode: 0o700 });
    // Воркер один: всё, что лежит во временной папке на старте, — сироты
    await this.cleanupTemp(0);
    this.boss = await getBoss('worker');
    await this.recoverStale(0);
    await this.reconcile();

    this.timers.push(
      setInterval(() => void this.reconcile(), RECONCILE_INTERVAL_MS),
      setInterval(() => void this.cleanupTemp(TEMP_MAX_AGE_MS), 86_400_000),
    );
    logger.info(
      { model: this.config.model, managerChannel: this.config.managerChannel },
      'воркер транскрибации запущен',
    );
    await this.loop();
  }

  /** Мягкая остановка: текущий распознаватель убиваем, задание возвращаем в очередь. */
  async stop(): Promise<void> {
    this.stopping = true;
    for (const timer of this.timers) clearInterval(timer);
    this.current?.abort();
    const job = this.currentJob;
    if (job) {
      // Перезапуск — не ошибка записи: попытку не тратим
      await this.boss.cancel(TRANSCRIPTION_QUEUE, job.id).catch(() => undefined);
      await this.setPending(job.data.callId).catch(() => undefined);
      await this.boss
        .send(TRANSCRIPTION_QUEUE, job.data, { singletonKey: job.data.callId })
        .catch(() => undefined);
    }
    await this.boss?.stop({ graceful: false, timeout: 5_000 }).catch(() => undefined);
    await prisma.$disconnect();
  }

  private async loop(): Promise<void> {
    while (!this.stopping) {
      try {
        if (!(await this.hasFreeSpace())) {
          await sleep(LOW_DISK_PAUSE_MS);
          continue;
        }
        const [job] = await this.boss.fetch<TranscriptionJob>(TRANSCRIPTION_QUEUE);
        if (!job) {
          await sleep(IDLE_POLL_MS);
          continue;
        }
        await this.handle(job);
      } catch (err) {
        logger.error({ err }, 'цикл воркера транскрибации: ошибка');
        await sleep(IDLE_POLL_MS);
      }
    }
  }

  private async handle(job: Job<TranscriptionJob>): Promise<void> {
    const { callId } = job.data;
    const attempt = job.retryCount + 1;
    const log = logger.child({ callId, jobId: job.id, attempt, model: this.config.model });
    const controller = new AbortController();
    this.current = controller;
    this.currentJob = job;
    const started = Date.now();
    let workDir: string | null = null;
    let audioSec: number | undefined;

    try {
      const call = await prisma.call.findUnique({
        where: { id: callId },
        select: {
          status: true,
          recordingKey: true,
          recordingReady: true,
          durationSeconds: true,
        },
      });
      if (!call || !isTranscribable(call) || !call.recordingKey) {
        throw new TranscriptionError('NO_RECORDING', 'у звонка нет записи в хранилище', false);
      }

      await prisma.callTranscript.upsert({
        where: { callId },
        create: {
          callId,
          status: 'PROCESSING',
          language: this.config.language,
          provider: TRANSCRIPTION_PROVIDER,
          attempts: 1,
          startedAt: new Date(),
        },
        update: { status: 'PROCESSING', attempts: { increment: 1 }, startedAt: new Date() },
      });
      await notifyCallUpdated(callId);

      workDir = await mkdtemp(path.join(this.config.tempDir, `${callId}-`));
      const input = path.join(workDir, 'recording');
      try {
        await downloadObject(call.recordingKey, input);
      } catch (err) {
        throw new TranscriptionError(
          'DOWNLOAD_FAILED',
          `S3: ${err instanceof Error ? err.name : 'ошибка'}`,
        );
      }

      const info = await probeAudio(input, controller.signal);
      audioSec = Math.round(info.durationSec);
      const segments = await transcribeFile(input, workDir, info, this.config, controller.signal);

      await prisma.callTranscript.update({
        where: { callId },
        data: {
          status: 'READY',
          language: this.config.language,
          provider: TRANSCRIPTION_PROVIDER,
          model: this.config.model,
          segments: segments as unknown as Prisma.InputJsonValue,
          fullText: buildFullText(segments),
          errorCode: null,
          errorMessage: null,
          completedAt: new Date(),
        },
      });
      await this.boss.complete(TRANSCRIPTION_QUEUE, job.id);
      await notifyCallUpdated(callId);
      log.info(
        {
          audioSec,
          channels: info.channels,
          segments: segments.length,
          elapsedMs: Date.now() - started,
        },
        'транскрибация готова',
      );
    } catch (err) {
      if (this.stopping) return;
      const error =
        err instanceof TranscriptionError
          ? err
          : new TranscriptionError(
              'INTERNAL',
              err instanceof Error ? `${err.name}: ${err.message}` : 'ошибка',
            );
      const final = !error.retryable || attempt >= this.config.maxAttempts;
      log.warn(
        { audioSec, elapsedMs: Date.now() - started, errorCode: error.code, final },
        'транскрибация не удалась',
      );
      await this.recordFailure(callId, error, final);
      if (error.retryable) {
        await this.boss.fail(TRANSCRIPTION_QUEUE, job.id, { code: error.code });
      } else {
        // Повтор ничего не изменит — закрываем задание без ретраев
        await this.boss.complete(TRANSCRIPTION_QUEUE, job.id, { code: error.code });
      }
    } finally {
      this.current = null;
      this.currentJob = null;
      // Временные файлы удаляются при любом исходе
      if (workDir) await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Старый готовый текст при ошибке повторного запуска не теряем. */
  private async recordFailure(
    callId: string,
    error: TranscriptionError,
    final: boolean,
  ): Promise<void> {
    const existing = await prisma.callTranscript.findUnique({
      where: { callId },
      select: { segments: true, completedAt: true },
    });
    if (!existing) return;
    const hasResult = existing.completedAt !== null && existing.segments !== null;
    await prisma.callTranscript.update({
      where: { callId },
      data: {
        status: final ? (hasResult ? 'READY' : 'FAILED') : 'PENDING',
        errorCode: error.code,
        errorMessage: error.message.replace(/https?:\/\/\S+/g, '[url]').slice(0, 500),
      },
    });
    await notifyCallUpdated(callId).catch(() => undefined);
  }

  private async setPending(callId: string): Promise<void> {
    await prisma.callTranscript.updateMany({
      where: { callId, status: 'PROCESSING' },
      data: { status: 'PENDING' },
    });
  }

  /**
   * PROCESSING, который давно не обновлялся, — след упавшего процесса.
   * На старте единственного воркера чужих заданий в работе быть не может,
   * поэтому возвращаем все; по таймеру — только старше часа.
   */
  private async recoverStale(olderThanMs: number): Promise<void> {
    const stale = await prisma.callTranscript.findMany({
      where: {
        status: 'PROCESSING',
        updatedAt: { lt: new Date(Date.now() - olderThanMs) },
        ...(this.currentJob ? { callId: { not: this.currentJob.data.callId } } : {}),
      },
      select: { callId: true },
    });
    for (const { callId } of stale) {
      await this.setPending(callId);
      await this.boss.send(TRANSCRIPTION_QUEUE, { callId }, { singletonKey: callId });
      logger.warn({ callId }, 'зависшая транскрибация возвращена в очередь');
    }
  }

  /** Добирает то, что не попало в очередь: сбой при постановке, рестарт web. */
  private async reconcile(): Promise<void> {
    try {
      await this.recoverStale(STALE_PROCESSING_MS);

      const pending = await prisma.callTranscript.findMany({
        where: { status: 'PENDING', updatedAt: { lt: new Date(Date.now() - 10 * 60_000) } },
        select: { callId: true },
        take: 200,
      });
      for (const { callId } of pending) {
        // exclusive-очередь отклонит дубль, если задание уже ждёт ретрая
        await this.boss.send(TRANSCRIPTION_QUEUE, { callId }, { singletonKey: callId });
      }

      if (!this.config.enabled) return;
      const missing = await prisma.call.findMany({
        where: {
          status: CallStatus.COMPLETED,
          recordingReady: true,
          recordingKey: { not: null },
          durationSeconds: { gt: 0 },
          transcript: null,
          startedAt: { gte: new Date(Date.now() - RECONCILE_WINDOW_MS) },
          endedAt: { lte: new Date(Date.now() - 2 * 60_000) },
        },
        select: { id: true },
        take: 100,
      });
      for (const { id } of missing) await enqueueTranscription(id);
    } catch (err) {
      logger.warn({ err }, 'сверка очереди транскрибации не удалась');
    }
  }

  private async hasFreeSpace(): Promise<boolean> {
    const stats = await statfs(this.config.tempDir);
    const freeMb = (stats.bavail * stats.bsize) / 1024 / 1024;
    if (freeMb >= this.config.minFreeMb) return true;
    logger.warn(
      { freeMb: Math.round(freeMb), minFreeMb: this.config.minFreeMb },
      'мало места на диске — транскрибация на паузе',
    );
    return false;
  }

  private async cleanupTemp(maxAgeMs: number): Promise<void> {
    try {
      const entries = await readdir(this.config.tempDir);
      for (const name of entries) {
        const full = path.join(this.config.tempDir, name);
        const info = await stat(full).catch(() => null);
        if (info && Date.now() - info.mtimeMs >= maxAgeMs) {
          await rm(full, { recursive: true, force: true });
        }
      }
    } catch (err) {
      logger.warn({ err }, 'очистка временных файлов транскрибации не удалась');
    }
  }
}
