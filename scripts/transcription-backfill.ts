/**
 * Ставит в очередь транскрибацию исторических записей за последние N дней.
 * По умолчанию история не расшифровывается — запускать осознанно, оценив
 * место на диске и длину очереди (docs/CALL_TRANSCRIPTION.md, 11).
 *
 *   pnpm exec tsx scripts/transcription-backfill.ts --days 5 [--redo] [--dry-run]
 *
 * --redo — заново расшифровать и готовые записи, сделанные другой моделью
 * (после смены TRANSCRIPTION_MODEL). Старый текст виден до замены новым.
 *
 * На сервере — в контейнере воркера:
 *   docker compose exec transcriber ./node_modules/.bin/tsx scripts/transcription-backfill.ts --days 5
 */
import { CallStatus } from '@prisma/client';

import { prisma } from '../lib/db';
import { transcriptionConfig } from '../lib/transcription/config';
import { enqueueTranscription, getBoss } from '../lib/transcription/queue';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

async function main() {
  const days = Number(arg('days'));
  if (!Number.isFinite(days) || days <= 0 || days > 90) {
    throw new Error('Укажите период: --days <1…90>');
  }
  const dryRun = process.argv.includes('--dry-run');
  const redo = process.argv.includes('--redo');
  const { model } = transcriptionConfig();

  const calls = await prisma.call.findMany({
    where: {
      status: CallStatus.COMPLETED,
      recordingReady: true,
      recordingKey: { not: null },
      durationSeconds: { gt: 0 },
      // Без расшифровки — всегда; с --redo ещё и готовые другой моделью
      OR: [
        { transcript: null },
        ...(redo
          ? [{ transcript: { status: 'READY', OR: [{ model: null }, { model: { not: model } }] } }]
          : []),
      ],
      startedAt: { gte: new Date(Date.now() - days * 86_400_000) },
    },
    orderBy: { startedAt: 'desc' },
    select: { id: true, durationSeconds: true },
  });
  const seconds = calls.reduce((sum, call) => sum + call.durationSeconds, 0);
  console.log(
    `Записей к расшифровке (${model}) за ${days} дн.: ${calls.length}, ${Math.round(seconds / 60)} мин аудио`,
  );
  if (dryRun) return;

  const results: Record<string, number> = {};
  for (const call of calls) {
    const result = await enqueueTranscription(call.id, { force: redo });
    results[result] = (results[result] ?? 0) + 1;
  }
  console.log('Итог постановки:', results);
  await (await getBoss()).stop({ graceful: false });
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
