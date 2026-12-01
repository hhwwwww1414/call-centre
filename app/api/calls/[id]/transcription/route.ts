import { handleRoute, notFound } from '@/lib/api';
import { callReadScopeFilter, canRetryTranscription, requireUser } from '@/lib/auth/rbac';
import { prisma } from '@/lib/db';
import { transcriptionConfig } from '@/lib/transcription/config';
import { readSegments } from '@/lib/transcription/segments';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/** Расшифровка видна тем же, кому видна сама запись (callReadScopeFilter). */
export async function GET(_request: Request, { params }: Params) {
  return handleRoute(async () => {
    const user = await requireUser();
    const { id } = await params;
    const call = await prisma.call.findFirst({
      where: { id, ...callReadScopeFilter(user) },
      select: {
        recordingReady: true,
        transcript: {
          select: {
            status: true,
            segments: true,
            model: true,
            errorCode: true,
            completedAt: true,
            updatedAt: true,
          },
        },
      },
    });
    if (!call?.recordingReady) throw notFound('Записи разговора нет');

    const transcript = call.transcript;
    return {
      enabled: transcriptionConfig().enabled,
      canRetry: canRetryTranscription(user.role),
      transcript: transcript
        ? {
            status: transcript.status,
            segments: readSegments(transcript.segments),
            model: transcript.model,
            errorCode: transcript.errorCode,
            completedAt: transcript.completedAt?.toISOString() ?? null,
            updatedAt: transcript.updatedAt.toISOString(),
          }
        : null,
    };
  });
}
