#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ ! -f .env ]]; then
  echo "[ERROR] Không tìm thấy .env tại $ROOT_DIR. Hãy copy từ .env.prod.example trước." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

DOMAIN="${DOMAIN:-}"
CERTBOT_EMAIL="${CERTBOT_EMAIL:-}"
if [[ -z "$DOMAIN" || "$DOMAIN" == *"example.com"* || "$DOMAIN" == *"yourdomain.com"* ]]; then
  echo "[ERROR] Vui lòng cấu hình DOMAIN thật trong .env trước khi xin SSL Certbot." >&2
  exit 1
fi
if [[ -z "$CERTBOT_EMAIL" || "$CERTBOT_EMAIL" == *"example.com"* || "$CERTBOT_EMAIL" == *"yourdomain.com"* ]]; then
  echo "[ERROR] Vui lòng cấu hình CERTBOT_EMAIL thật trong .env." >&2
  exit 1
fi

COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)
LIVE_PATH="/etc/letsencrypt/live/${DOMAIN}"

echo "[1/4] Đảm bảo PostgreSQL & Web sẵn sàng..."
"${COMPOSE[@]}" up -d postgres web

echo "[2/4] Tạo chứng chỉ tạm thời (nếu chưa có) để Nginx khởi động cổng :443..."
if "${COMPOSE[@]}" run --rm --entrypoint "sh -c" certbot "test -f '${LIVE_PATH}/fullchain.pem'"; then
  echo "  -> Đã có chứng chỉ cho ${DOMAIN}, bỏ qua bước tạo chứng chỉ tạm."
else
  "${COMPOSE[@]}" run --rm --entrypoint "sh -c" certbot "\
    mkdir -p '${LIVE_PATH}' && \
    openssl req -x509 -nodes -newkey rsa:2048 -days 1 \
      -keyout '${LIVE_PATH}/privkey.pem' \
      -out '${LIVE_PATH}/fullchain.pem' \
      -subj '/CN=localhost'"

  echo "[3/4] Khởi động Nginx (tạm) & xóa chứng chỉ giả trước khi gọi Let's Encrypt..."
  "${COMPOSE[@]}" up -d --force-recreate nginx
  "${COMPOSE[@]}" run --rm --entrypoint "sh -c" certbot "\
    rm -rf /etc/letsencrypt/live/${DOMAIN} /etc/letsencrypt/archive/${DOMAIN} /etc/letsencrypt/renewal/${DOMAIN}.conf"

  echo "[4/4] Cấp chứng chỉ SSL Let's Encrypt cho ${DOMAIN}..."
  "${COMPOSE[@]}" run --rm --entrypoint "certbot" certbot \
    certonly --webroot -w /var/www/certbot \
    --email "${CERTBOT_EMAIL}" \
    -d "${DOMAIN}" \
    --rsa-key-size 4096 \
    --agree-tos --no-eff-email --non-interactive
fi

echo "[Reload] Tải lại Nginx với chứng chỉ SSL thật & bật service certbot gia hạn tự động..."
"${COMPOSE[@]}" up -d nginx certbot
"${COMPOSE[@]}" exec nginx nginx -s reload
echo "[OK] SSL HTTPS cho https://${DOMAIN} đã sẵn sàng."
