-- Транскрибация записей (docs/CALL_TRANSCRIPTION.md): только новые колонки,
-- существующие звонки и транскрипты не трогаем.
ALTER TABLE "CallTranscript"
  ADD COLUMN "model"        TEXT,
  ADD COLUMN "attempts"     INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "errorCode"    TEXT,
  ADD COLUMN "errorMessage" TEXT,
  ADD COLUMN "startedAt"    TIMESTAMP(3),
  ADD COLUMN "completedAt"  TIMESTAMP(3);

CREATE INDEX "CallTranscript_status_updatedAt_idx" ON "CallTranscript"("status", "updatedAt");
