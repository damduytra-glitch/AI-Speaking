FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

ARG NEXT_PUBLIC_SPEAKAI_API_URL=/gpu
ARG NEXT_PUBLIC_DEFAULT_LLM_ENDPOINT=https://revidapi.com/v1/chat/completions
ARG NEXT_PUBLIC_DEFAULT_LLM_MODEL=deepseek-v4.1-flash

ENV NEXT_PUBLIC_SPEAKAI_API_URL=$NEXT_PUBLIC_SPEAKAI_API_URL
ENV NEXT_PUBLIC_DEFAULT_LLM_ENDPOINT=$NEXT_PUBLIC_DEFAULT_LLM_ENDPOINT
ENV NEXT_PUBLIC_DEFAULT_LLM_MODEL=$NEXT_PUBLIC_DEFAULT_LLM_MODEL
ENV NEXT_TELEMETRY_DISABLED=1

RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
ENV MEDIA_ROOT=/data/media
ENV NEXT_TELEMETRY_DISABLED=1

RUN apk add --no-cache su-exec \
    && addgroup -g 1001 -S nodejs \
    && adduser -S nextjs -u 1001 -G nodejs \
    && mkdir -p /data/media \
    && chown -R nextjs:nodejs /data/media \
    && printf '#!/bin/sh\nset -e\nmkdir -p "${MEDIA_ROOT:-/data/media}"\nchown -R nextjs:nodejs "${MEDIA_ROOT:-/data/media}"\nexec su-exec nextjs:nodejs "$@"\n' > /entrypoint.sh \
    && chmod +x /entrypoint.sh

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

EXPOSE 3000
ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "server.js"]
