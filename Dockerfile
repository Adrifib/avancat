# Demà, millor — imatge única: PWA (Vite) + API FastAPI al mateix origen.
FROM node:22-slim AS web
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    DEMA_DB_PATH=/data/dema.db DEMA_SECURE_COOKIES=1 PORT=8000
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt && mkdir -p /data
COPY backend/ ./backend/
COPY --from=web /app/frontend/dist ./frontend/dist
EXPOSE 8000
# --proxy-headers: darrere del proxy HTTPS de la plataforma, l'esquema ha de ser https
# perquè la comprovació d'Origin i les galetes Secure funcionin.
CMD ["sh", "-c", "uvicorn backend.app:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips='*'"]
