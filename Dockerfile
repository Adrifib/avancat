# Demà, millor — imatge única: PWA (Vite) + API FastAPI al mateix origen.
FROM node:22-slim AS web
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
# Model de Whisper inclòs a la imatge perquè la transcripció funcioni sense xarxa.
# --build-arg WHISPER_MODEL= (buit) construeix la imatge sense assistent de veu.
# large-v3-turbo: el que millor entén el català dels provats (base, small, medium); ~12 s per gravació en CPU.
ARG WHISPER_MODEL=large-v3-turbo
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    DEMA_DB_PATH=/data/dema.db DEMA_SECURE_COOKIES=1 PORT=8000
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt && mkdir -p /data
RUN if [ -n "$WHISPER_MODEL" ]; then \
      python -c "import sys; from faster_whisper import download_model; download_model(sys.argv[1], output_dir='/app/models/whisper')" "$WHISPER_MODEL" \
      && rm -rf /app/models/whisper/.cache /root/.cache; \
    fi
ENV DEMA_WHISPER_MODEL=${WHISPER_MODEL:+/app/models/whisper} DEMA_WHISPER_PRELOAD=1 HF_HUB_OFFLINE=1
COPY backend/ ./backend/
COPY --from=web /app/frontend/dist ./frontend/dist
EXPOSE 8000
# --proxy-headers: darrere del proxy HTTPS de la plataforma, l'esquema ha de ser https
# perquè la comprovació d'Origin i les galetes Secure funcionin.
CMD ["sh", "-c", "uvicorn backend.app:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
