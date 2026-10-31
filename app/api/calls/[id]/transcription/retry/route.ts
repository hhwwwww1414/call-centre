import { handleRoute, notFound, serviceUnavailable } from '@/lib/api';
import { writeAudit } from '@/lib/audit';
import { AuthError, callScopeFilter, canRetryTranscription, requireUser } from '@/lib/auth/rbac';
import { prisma } from '@/lib/db';
import { enqueueTranscription } from '@/lib/transcription/queue';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * Повторная постановка в очередь. От браузера — только id звонка: какой
 * файл распознавать, воркер берёт из БД.
 */
export async function POST(_request: Request, { params }: Params) {
  return handleRoute(async () => {
    const user = await requireUser();
    if (!canRetryTranscription(user.role)) throw new AuthError('Недостаточно прав', 403);
    const { id } = await params;
    const call = await prisma.call.findFirst({
      where: { id, ...callScopeFilter(user) },
      select: { id: true, recordingReady: true },
    });
    if (!call?.recordingReady) throw notFound('Записи разговора нет');

    const result = await enqueueTranscription(call.id, { force: true });
    if (result === 'disabled') throw serviceUnavailable('Транскрибация выключена');
    if (result === 'skipped') throw notFound('Запись ещё не перенесена в хранилище');

    await writeAudit({
      actorId: user.id,
      action: 'call.transcription.retry',
      entityType: 'Call',
      entityId: call.id,
      meta: { result },
    });
    return { ok: true, result };
  });
}
