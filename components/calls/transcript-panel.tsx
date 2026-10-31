'use client';

import { AlertTriangle, FileText, Loader2, RotateCcw, X } from 'lucide-react';
import * as React from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useRetryTranscription } from '@/lib/client/hooks';
import type { TranscriptionResponse, TranscriptSpeaker } from '@/lib/client/types';
import { ru } from '@/lib/i18n/ru';
import { cn } from '@/lib/utils';

type Transcript = NonNullable<TranscriptionResponse['transcript']>;

const SPEAKER: Record<TranscriptSpeaker, { label: string; className: string }> = {
  manager: { label: ru.calls.speakerManager, className: 'text-[var(--brand-text)]' },
  client: { label: ru.calls.speakerClient, className: 'text-[var(--foreground)]' },
  unknown: { label: ru.calls.speakerUnknown, className: 'text-[var(--text-secondary)]' },
};

function timecode(ms: number): string {
  const total = Math.floor(ms / 1000);
  const minutes = String(Math.floor(total / 60)).padStart(2, '0');
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}

/** Кнопка рядом со «Скачать»: подпись отражает состояние расшифровки (ТЗ 10). */
export function TranscriptButton({
  data,
  open,
  onToggle,
}: {
  data: TranscriptionResponse | undefined;
  open: boolean;
  onToggle: () => void;
}) {
  const transcript = data?.transcript ?? null;
  const ready = transcript?.status === 'READY';
  // Выключенная транскрибация прячет кнопку, но готовый текст остаётся доступен
  if (!data || (!data.enabled && !ready)) return null;

  const failed = transcript?.status === 'FAILED';
  const label = ready
    ? ru.calls.transcript
    : failed
      ? ru.calls.transcriptFailed
      : ru.calls.transcriptPending;
  // Крутится только реальная работа: у звонка без задания спиннера нет
  const busy = transcript !== null && !ready && !failed;
  const Icon = failed ? AlertTriangle : busy ? Loader2 : FileText;

  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onToggle}
      aria-expanded={open}
      className={cn('text-2xs', failed && 'text-[var(--destructive)]')}
    >
      <Icon aria-hidden className={cn(busy && 'animate-spin')} />
      {label}
    </Button>
  );
}

export function TranscriptPanel({
  callId,
  data,
  currentTime,
  onSeek,
  onClose,
}: {
  callId: string;
  data: TranscriptionResponse;
  currentTime: number;
  onSeek: (seconds: number) => void;
  onClose: () => void;
}) {
  const transcript = data.transcript;
  const headingId = React.useId();

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-lg border border-[var(--border)] bg-[var(--card)] p-3"
    >
      <header className="flex items-center justify-between gap-2">
        <h3 id={headingId} className="text-sm font-medium">
          {ru.calls.transcript}
        </h3>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label={ru.common.close}>
          <X aria-hidden />
        </Button>
      </header>
      <TranscriptBody
        callId={callId}
        transcript={transcript}
        canRetry={data.canRetry}
        currentTime={currentTime}
        onSeek={onSeek}
      />
    </section>
  );
}

function TranscriptBody({
  callId,
  transcript,
  canRetry,
  currentTime,
  onSeek,
}: {
  callId: string;
  transcript: Transcript | null;
  canRetry: boolean;
  currentTime: number;
  onSeek: (seconds: number) => void;
}) {
  const status = transcript?.status ?? 'PENDING';
  const segments = transcript?.segments ?? [];
  const hasText = segments.length > 0 && transcript?.completedAt;

  // Пока идёт повтор, показываем прошлый готовый текст, а не пустой блок
  if (!hasText) {
    if (status === 'FAILED') {
      return (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-xs text-[var(--text-muted)]">{ru.calls.transcriptFailedHint}</p>
          {canRetry ? <RetryButton callId={callId} /> : null}
        </div>
      );
    }
    if (status === 'READY') {
      return <p className="text-xs text-[var(--text-muted)]">{ru.calls.transcriptEmpty}</p>;
    }
    return (
      <p role="status" className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
        <Loader2 className="size-4 animate-spin" aria-hidden />
        {status === 'PROCESSING' ? ru.calls.transcriptProcessing : ru.calls.transcriptQueued}
      </p>
    );
  }

  const nowMs = currentTime * 1000;
  return (
    <div className="flex flex-col gap-2">
      {status === 'PENDING' || status === 'PROCESSING' ? (
        <p role="status" className="text-2xs text-[var(--text-muted)]">
          {ru.calls.transcriptUpdating}
        </p>
      ) : null}
      <ol className="flex max-h-96 flex-col gap-1 overflow-y-auto pr-1 select-text">
        {segments.map((segment, index) => {
          const active = nowMs >= segment.startMs && nowMs < segment.endMs;
          const speaker = SPEAKER[segment.speaker] ?? SPEAKER.unknown;
          return (
            <li
              key={`${segment.startMs}-${index}`}
              aria-current={active ? 'true' : undefined}
              className={cn(
                'rounded-md px-2 py-1.5 transition-colors',
                segment.speaker === 'manager' && 'border-l-2 border-[var(--brand)]',
                segment.speaker === 'client' && 'border-l-2 border-[var(--border-strong)]',
                active && 'bg-[var(--brand-soft)]',
              )}
            >
              <div className="flex items-baseline gap-2">
                <button
                  type="button"
                  onClick={() => onSeek(segment.startMs / 1000)}
                  aria-label={`${ru.calls.transcriptSeek} ${timecode(segment.startMs)}`}
                  className="numeric text-2xs text-[var(--text-muted)] tabular-nums hover:text-[var(--brand-text)] hover:underline"
                >
                  [{timecode(segment.startMs)}]
                </button>
                <span className={cn('text-2xs font-semibold', speaker.className)}>
                  {speaker.label}
                </span>
              </div>
              <p className="text-sm leading-snug">{segment.text}</p>
            </li>
          );
        })}
      </ol>
      {canRetry && transcript?.errorCode ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-2xs text-[var(--text-muted)]">{ru.calls.transcriptFailed}</p>
          <RetryButton callId={callId} />
        </div>
      ) : null}
    </div>
  );
}

function RetryButton({ callId }: { callId: string }) {
  const retry = useRetryTranscription(callId);
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={retry.isPending}
      onClick={() =>
        retry.mutate(undefined, {
          onSuccess: () => toast.success(ru.calls.transcriptRetryQueued),
          onError: (error) => toast.error(error.message),
        })
      }
    >
      <RotateCcw aria-hidden />
      {ru.calls.transcriptRetry}
    </Button>
  );
}
