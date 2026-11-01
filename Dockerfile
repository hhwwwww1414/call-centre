# syntax=docker/dockerfile:1.7

# ─── deps ───────────────────────────────────────────────────────────────────
FROM node:22-alpine AS deps
WORKDIR /app

RUN corepack enable && apk add --no-cache libc6-compat openssl

COPY package.json pnpm-lock.yaml ./
COPY prisma ./prisma

# Полный набор зависимостей нужен для сборки; prisma generate ставит движки
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store && \
    pnpm install --frozen-lockfile

# ─── builder ────────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && apk add --no-cache libc6-compat openssl

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ARG BUILD_VERSION=dev
ENV BUILD_VERSION=$BUILD_VERSION
ENV NEXT_TELEMETRY_DISABLED=1
# Потолок кучи: на VPS с 4 ГБ сборка иначе уходит в OOM и падает без внятной
# ошибки («signal: killed»). Значение переопределяется build-аргументом.
ARG NODE_HEAP_MB=3072
ENV NODE_OPTIONS=--max-old-space-size=$NODE_HEAP_MB

# next build требует переменные окружения только для типов, не для подключения:
# реальный DATABASE_URL приходит в рантайме
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build?schema=public"

RUN pnpm exec prisma generate && pnpm exec next build

# Движок Prisma — нативный бинарник, трассировщик Next его не видит.
# Собираем сгенерированный клиент в предсказуемое место: под pnpm он лежит
# внутри .pnpm/@prisma+client@…/, и путь в COPY заранее не выписать.
RUN set -eux; \
    src="$(dirname "$(find /app/node_modules/.pnpm -path '*/.prisma/client/default.js' -print -quit)")"; \
    mkdir -p /prisma-client; \
    cp -a "$src/." /prisma-client/; \
    ls -1 /prisma-client | head -20; \
    test -n "$(find /prisma-client -name 'libquery_engine*' -o -name '*.node' | head -1)"

# ─── migrator ───────────────────────────────────────────────────────────────
# Отдельная стадия под `prisma migrate deploy`: CLI и движки миграций весят
# сотни мегабайт, в рантайме они не нужны. Запускается разово из deploy.sh.
#
# Наследуемся от deps, а не от builder: миграциям не нужна сборка Next.
# Иначе на слабом сервере два `next build` идут параллельно и падают по памяти.
FROM deps AS migrator
WORKDIR /app

# Тем же образом запускаются сид-скрипты и аварийная установка пароля,
# а они тянут код из lib/ — без него tsx не найдёт модули
COPY tsconfig.json ./
COPY lib ./lib
COPY scripts ./scripts

CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

# ─── whisper ────────────────────────────────────────────────────────────────
# whisper.cpp для воркера транскрибации (docs/CALL_TRANSCRIPTION.md).
# Собирается на том же сервере, где работает, поэтому GGML_NATIVE включён:
# AVX2 заметно ускоряет распознавание на 2 vCPU.
FROM alpine:3.22 AS whisper
ARG WHISPER_VERSION=v1.9.5
# Через пробел, имена файлов без ggml-/.bin. base/small на телефонном звуке
# 8 кГц нечитаемы — по умолчанию large-v3-turbo (~900 МБ памяти)
ARG WHISPER_MODELS="large-v3-turbo-q5_0"
RUN apk add --no-cache build-base cmake git curl
RUN git clone --depth 1 --branch "$WHISPER_VERSION" https://github.com/ggml-org/whisper.cpp /src
WORKDIR /src
RUN cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF \
      -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF -DGGML_NATIVE=ON && \
    cmake --build build -j2 --target whisper-cli && \
    install -D build/bin/whisper-cli /opt/whisper/bin/whisper-cli
RUN set -eux; mkdir -p /opt/whisper/models; \
    for model in $WHISPER_MODELS; do \
      curl -fsSL -o "/opt/whisper/models/ggml-$model.bin" \
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-$model.bin"; \
    done; \
    curl -fsSL -o /opt/whisper/models/ggml-silero-v5.1.2.bin \
      https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin

# ─── transcriber ────────────────────────────────────────────────────────────
# Отдельный процесс воркера. Наследуется от deps, как и migrator: слои
# node_modules общие, лишнего места на диске образ почти не занимает.
FROM deps AS transcriber
WORKDIR /app

RUN apk add --no-cache ffmpeg libgomp libstdc++ tzdata

COPY --from=whisper /opt/whisper /opt/whisper
ENV PATH="/opt/whisper/bin:$PATH" \
    WHISPER_MODELS_DIR=/opt/whisper/models \
    NODE_ENV=production

COPY tsconfig.json ./
COPY lib ./lib
COPY scripts ./scripts
RUN pnpm exec prisma generate && \
    mkdir -p /var/tmp/vin2win-transcription && \
    chown node:node /var/tmp/vin2win-transcription

USER node
# tsx напрямую, без pnpm: corepack у пользователя node полез бы качать pnpm
CMD ["./node_modules/.bin/tsx", "scripts/transcription-worker.ts"]

# ─── runner ─────────────────────────────────────────────────────────────────
FROM node:22-alpine AS runner
WORKDIR /app

RUN apk add --no-cache openssl curl tzdata && \
    addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# ARG не переходит между стадиями — объявляем заново, иначе /api/health
# рапортует "dev" и по нему нельзя понять, какая сборка сейчас живая
ARG BUILD_VERSION=dev
ENV BUILD_VERSION=$BUILD_VERSION

COPY --from=builder /app/public ./public

# output: 'standalone' — Next сам трассирует зависимости и кладёт в образ
# только реально используемый код, включая клиент Prisma и его движок.
# Вручную node_modules не копируем: под pnpm раскладка другая
# (@prisma/client лежит в .pnpm/, а не в node_modules/.prisma).
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Схема — для отладки и как источник правды о структуре БД рядом с кодом
COPY --from=builder --chown=nextjs:nodejs /app/prisma/schema.prisma ./prisma/schema.prisma

# Клиент Prisma вместе с движком запроса: standalone тянет JS-обёртку,
# но нативный бинарник в трассировку не попадает
COPY --from=builder --chown=nextjs:nodejs /prisma-client ./node_modules/.prisma/client

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
