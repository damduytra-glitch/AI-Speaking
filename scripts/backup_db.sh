#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

BACKUP_DIR="${ROOT_DIR}/backups"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
STAMP="$(date +%Y%m%d_%H%M%S)"
mkdir -p "$BACKUP_DIR"

PG_USER="${POSTGRES_USER:-speakai}"
PG_DB="${POSTGRES_DB:-speakai}"
DB_FILE="${BACKUP_DIR}/speakai_db_${STAMP}.sql.gz"
MEDIA_FILE="${BACKUP_DIR}/speakai_media_${STAMP}.tar.gz"

echo "[1/3] Sao lưu PostgreSQL -> ${DB_FILE}"
docker exec -e PGPASSWORD="${POSTGRES_PASSWORD:-speakai_pg_2026}" speakai-postgres \
  pg_dump -U "$PG_USER" -d "$PG_DB" --clean --if-exists --no-owner --no-privileges \
  | gzip -9 > "$DB_FILE"

echo "[2/3] Sao lưu Docker volume media_data -> ${MEDIA_FILE}"
MEDIA_VOL="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/data/media"}}{{.Name}}{{end}}{{end}}' speakai-web)"
if [[ -n "$MEDIA_VOL" ]]; then
  docker run --rm -v "${MEDIA_VOL}:/src:ro" -v "${BACKUP_DIR}:/dst" alpine \
    tar -czf "/dst/$(basename "$MEDIA_FILE")" -C /src .
else
  echo "[WARN] Không tìm thấy volume /data/media trên speakai-web, bỏ qua backup media."
fi

echo "[3/3] Dọn backup cũ hơn ${RETENTION_DAYS} ngày..."
find "$BACKUP_DIR" -type f -name 'speakai_*' -mtime "+${RETENTION_DAYS}" -delete

ls -lh "$BACKUP_DIR" | tail -n 10
echo "[OK] Hoàn tất backup lúc ${STAMP}."
