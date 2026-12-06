#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ ! -f .env ]]; then
  echo "[ERROR] Không tìm thấy .env tại $ROOT_DIR. Copy .env.prod.example -> .env và điền biến môi trường trước." >&2
  exit 1
fi

set -a
# shellcheck disable=SC1091
source .env
set +a

if [[ -z "${DOMAIN:-}" || "${DOMAIN}" == *"example.com"* || "${DOMAIN}" == *"yourdomain.com"* ]]; then
  echo "[ERROR] DOMAIN trong .env chưa được đặt tên miền thực tế." >&2
  exit 1
fi

if [[ "${POSTGRES_PASSWORD:-}" == "speakai_pg_2026" || "${POSTGRES_PASSWORD:-}" == CHANGE_ME* ]]; then
  echo "[WARN] POSTGRES_PASSWORD đang dùng giá trị mặc định/mẫu — khuyến nghị đổi mật khẩu mạnh trước khi mở public." >&2
fi
if [[ "${JWT_SECRET:-}" == "speakai_jwt_secret_key_2026_local" || "${JWT_SECRET:-}" == CHANGE_ME* ]]; then
  echo "[WARN] JWT_SECRET đang dùng giá trị mặc định/mẫu — khuyến nghị đổi khóa ngẫu nhiên >= 32 ký tự trên server." >&2
fi

COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml)

echo "[1/5] Kiểm tra cấu hình Docker Compose..."
"${COMPOSE[@]}" config --quiet

echo "[2/5] Build production images (web, backend)..."
"${COMPOSE[@]}" build web backend

echo "[3/5] Khởi động PostgreSQL và áp dụng migration index..."
"${COMPOSE[@]}" up -d postgres
for i in $(seq 1 30); do
  if docker exec speakai-postgres pg_isready -U "${POSTGRES_USER:-speakai}" -d "${POSTGRES_DB:-speakai}" >/dev/null 2>&1; then
    break
  fi
  sleep 2
done

if [[ -d db/migrations ]]; then
  for mig in db/migrations/*.sql; do
    [[ -f "$mig" ]] || continue
    echo "  -> Applying migration: $mig"
    docker exec -i -e PGPASSWORD="${POSTGRES_PASSWORD}" speakai-postgres \
      psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-speakai}" -d "${POSTGRES_DB:-speakai}" < "$mig"
  done
fi

echo "[4/5] Khởi động toàn bộ dịch vụ production..."
"${COMPOSE[@]}" up -d

echo "[5/5] Kiểm tra health Web & AI GPU..."
for i in $(seq 1 60); do
  web_ok=0
  gpu_ok=0
  docker exec speakai-web node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" >/dev/null 2>&1 && web_ok=1
  docker exec speakai-backend curl -fsS http://127.0.0.1:8000/health >/dev/null 2>&1 && gpu_ok=1
  if [[ "$web_ok" -eq 1 && "$gpu_ok" -eq 1 ]]; then
    echo "[OK] Deploy thành công! Truy cập https://${DOMAIN}"
    "${COMPOSE[@]}" ps
    exit 0
  fi
  sleep 2
done

echo "[ERROR] Timeout chờ Web/GPU healthcheck. Kiểm tra log:" >&2
"${COMPOSE[@]}" logs --tail=50
exit 1
