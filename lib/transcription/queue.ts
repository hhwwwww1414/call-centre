import { CallStatus, Prisma } from '@prisma/client';
import { PgBoss } from 'pg-boss';

import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { buildListenerConfig } from '@/lib/realtime/pg-config';
import {
  TRANSCRIPTION_PROVIDER,
  TRANSCRIPTION_QUEUE,
  transcriptionConfig,
} from '@/lib/transcription/config';

export type TranscriptionJob = { callId: string };

/**
 * Очередь pg-boss в той же базе. Web-приложение только кладёт задания,
 * обслуживание очереди (истечение, ретраи, чистка) ведёт воркер.
 */
const globalForBoss = globalThis as unknown as { transcriptionBoss?: Promise<PgBoss> };

export function getBoss(role: 'web' | 'worker' = 'web'): Promise<PgBoss> {
  globalForBoss.transcriptionBoss ??= startBoss(role).catch((err) => {
    globalForBoss.transcriptionBoss = undefined;
    throw err;
  });
  return globalForBoss.transcriptionBoss;
}

async function startBoss(role: 'web' | 'worker'): Promise<PgBoss> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL не задан');
  const { connectionString, ssl } = buildListenerConfig(url);
  const boss = new PgBoss({
    connectionString,
    ssl,
    application_name: `vin2win-crm-${role}-queue`,
    max: role === 'worker' ? 3 : 2,
    supervise: role === 'worker',
    schedule: false,
  });
  boss.on('error', (err) => logger.warn({ err }, 'очередь транскрибации: ошибка pg-boss'));
  await boss.start();

  const { maxAttempts } = transcriptionConfig();
  // exclusive + singletonKey=callId: по звонку не больше одного задания
  // в ожидании или в работе, повторная постановка молча отклоняется
  await boss.createQueue(TRANSCRIPTION_QUEUE, {
    policy: 'exclusive',
    retryLimit: Math.max(0, maxAttempts - 1),
    retryDelay: 60,
    retryBackoff: true,
    retryDelayMax: 30 * 60,
    // Зависшее больше часа задание pg-boss вернёт в очередь сам
    expireInSeconds: 60 * 60,
    deleteAfterSeconds: 7 * 86_400,
  });
  return boss;
}

/** Есть ли что расшифровывать: состоявшийся разговор с записью в нашем S3. */
export function isTranscribable(call: {
  status: CallStatus;
  recordingKey: string | null;
  recordingReady: boolean;
  durationSeconds: number;
}): boolean {
  return (
    call.status === CallStatus.COMPLETED &&
    call.recordingReady &&
    Boolean(call.recordingKey) &&
    call.durationSeconds > 0
  );
}

export type EnqueueResult = 'queued' | 'duplicate' | 'exists' | 'skipped' | 'disabled';

/**
 * Ставит запись в очередь. Идемпотентно по callId: повторный вебхук или
 * повторное архивирование не создают ни второго задания, ни второго
 * транскрипта. `force` — ручной повтор: готовый текст остаётся до успеха.
 */
export async function enqueueTranscription(
  callId: string,
  { force = false }: { force?: boolean } = {},
): Promise<EnqueueResult> {
  if (!transcriptionConfig().enabled) return 'disabled';

  const call = await prisma.call.findUnique({
    where: { id: callId },
    select: {
      status: true,
      recordingKey: true,
      recordingReady: true,
      durationSeconds: true,
      transcript: { select: { status: true } },
    },
  });
  if (!call || !isTranscribable(call)) return 'skipped';
  if (call.transcript && !force) return 'exists';

  const { language } = transcriptionConfig();
  // Сначала строка, потом задание: если отправка сорвётся, PENDING-строку
  // подберёт сверка воркера, а воркер не встретит задание без строки
  await prisma.callTranscript.upsert({
    where: { callId },
    create: { callId, status: 'PENDING', language, provider: TRANSCRIPTION_PROVIDER },
    update: { status: 'PENDING', errorCode: null, errorMessage: null },
  });
  await notifyCallUpdated(callId);

  const boss = await getBoss();
  const jobId = await boss.send(TRANSCRIPTION_QUEUE, { callId } satisfies TranscriptionJob, {
    singletonKey: callId,
  });
  if (!jobId) return 'duplicate';
  logger.info({ callId, jobId }, 'транскрибация поставлена в очередь');
  return 'queued';
}

/** Фоновая постановка из архивирования записи — ошибки не мешают звонку. */
export function scheduleTranscription(callId: string): void {
  enqueueTranscription(callId).catch((err) =>
    logger.warn({ err, callId }, 'не удалось поставить транскрибацию в очередь'),
  );
}

/**
 * Карточка звонка обновляется через тот же канал call_events, что и журнал.
 * Таблица транскриптов триггера не имеет — шлём событие звонка вручную.
 */
export async function notifyCallUpdated(callId: string): Promise<void> {
  const call = await prisma.call.findUnique({
    where: { id: callId },
    select: { id: true, userId: true, status: true, direction: true, outcome: true },
  });
  if (!call) return;
  const payload = JSON.stringify({
    event: 'call.updated',
    id: call.id,
    userId: call.userId,
    status: call.status,
    direction: call.direction,
    outcome: call.outcome,
    at: new Date().toISOString(),
  });
  await prisma.$executeRaw(Prisma.sql`SELECT pg_notify('call_events', ${payload})`);
}
