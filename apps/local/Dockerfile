# SUHBAT — server (masalan, Hetzner) uchun konteyner. Qurish: apps/local papkasidan.
FROM node:22-alpine

ENV NODE_ENV=production \
    SUHBAT_DATA_DIR=/data \
    SUHBAT_HOST=0.0.0.0 \
    SUHBAT_PORT=4780 \
    SUHBAT_TRUST_PROXY=1

# ffmpeg (ffprobe): yuklangan audio davomiyligini serverning o'zi o'lchashi uchun (limit va daqiqa hisobi).
RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.mjs ./
COPY lib ./lib
COPY public ./public

RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 4780

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:4780/healthz >/dev/null || exit 1

# Deploy paytida server SIGTERM oladi: yangi so'rov qabul qilmaydi va ochiq yozuvlarni diskka tugatadi.
STOPSIGNAL SIGTERM

CMD ["node", "server.mjs"]
