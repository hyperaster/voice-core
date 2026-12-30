FROM --platform=$BUILDPLATFORM node:22-alpine AS web-builder

WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates tzdata ffmpeg curl \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir pillow

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TZ=Asia/Shanghai \
    VH_HOST=0.0.0.0 \
    VH_PORT=11020 \
    VH_DATA_DIR=/data \
    VH_WEB_DIR=/app/web \
    VH_LIBRARY_ROOT=/library

WORKDIR /app
COPY app.py /app/app.py
COPY voice_hub/ /app/voice_hub/
COPY --from=web-builder /web/ /app/web/

RUN mkdir -p /data /library \
    && chmod -R a+rX /app \
    && chmod 777 /data

EXPOSE 11020

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:11020/api/health >/dev/null || exit 1

CMD ["python3", "/app/app.py"]
