/**
 * Воркер транскрибации записей звонков (docs/CALL_TRANSCRIPTION.md).
 * Отдельный процесс и контейнер: распознавание не идёт в Next.js, а падение
 * воркера не задевает CRM.
 *
 *   pnpm exec tsx scripts/transcription-worker.ts
 */
import { logger } from '../lib/logger';
import { TranscriptionWorker } from '../lib/transcription/worker';

const worker = new TranscriptionWorker();

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'воркер транскрибации останавливается');
  await worker.stop();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

worker.start().catch((err) => {
  logger.fatal({ err }, 'воркер транскрибации упал');
  process.exit(1);
});
