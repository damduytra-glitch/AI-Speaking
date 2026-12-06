# Hướng dẫn Deploy SpeakAI-Eval lên Linux GPU Server

Tài liệu này mô tả quy trình đóng gói và vận hành SpeakAI-Eval bản Production (Ubuntu + Docker Engine + NVIDIA GPU + Nginx HTTPS + PostgreSQL).

## 1. Kiến trúc Local vs Production
* **Chạy Local (Windows/WSL2 HTTP `:80`):** Dùng `docker-compose.yml` + `nginx/nginx.conf` qua `.\start_local.bat` hoặc `.\start_local.ps1`.
* **Chạy Production Server (Linux HTTPS `:443` + Let's Encrypt):** Dùng compose overlay `docker-compose.prod.yml` + `nginx/nginx.prod.conf.template`.

Các điểm tối ưu đã áp dụng:
1. **Nginx:** Bật `gzip`, `upstream keepalive`, cache dài hạn cho `/_next/static/`, giới hạn tốc độ brute-force ở `/api/auth/login` (`20r/m`), tắt buffering cho upload audio `/gpu/`, header bảo mật (`HSTS`, `X-Frame-Options`, `X-Content-Type-Options`) và **offload streaming audio (`X-Accel-Redirect` + `sendfile`)** trực tiếp từ Nginx qua `/_internal_media/`.
2. **Docker & Bảo mật:** Container `web` chạy dưới user non-root `nextjs` (`uid 1001`), có `init: true`, `no-new-privileges:true`, xoay vòng log JSON (`20m` x 3 files), khóa port `5432` khỏi public trên bản prod, khóa `CORS_ALLOWED_ORIGINS` ở `backend_api.py`, và bổ sung volume `df_cache` giữ checkpoint `DeepFilterNet3`.
3. **PostgreSQL:** Bổ sung index cho 4 khóa ngoại còn thiếu (`created_by`, `marked_by`, `assigned_by`) và 3 partial index trong `db/migrations/001_perf_indexes.sql`, cấu hình `statement_timeout` & `PG_POOL_MAX` ở `web/src/lib/server/db.ts`.

## 2. Chuẩn bị trên Linux Server
1. Cài đặt Docker Engine, Docker Compose v2 và `nvidia-container-toolkit`.
2. Đưa mã nguồn + các thư mục model local (`transformer_models/`, `speaker-diarize/pretrained_models/`) lên server.
3. Tạo `.env` từ mẫu production và điền đầy đủ thông số:
   ```bash
   cp .env.prod.example .env
   chmod 600 .env
   nano .env
   ```
   Bắt buộc đổi: `DOMAIN`, `CERTBOT_EMAIL`, `CORS_ALLOWED_ORIGINS=https://<DOMAIN>`, `POSTGRES_PASSWORD`, `DATABASE_URL`, `JWT_SECRET`, `ADMIN_PASSWORD`.

## 3. Cấp SSL & Deploy
```bash
chmod +x scripts/*.sh

# Bước 1: Tạo chứng chỉ SSL Let's Encrypt lần đầu cho DOMAIN
./scripts/init_ssl.sh

# Bước 2: Build, chạy migration SQL và khởi động toàn bộ stack production
./scripts/deploy_prod.sh
```

## 4. Sao lưu & Bảo trì
```bash
# Backup PostgreSQL (.sql.gz) + media volume (.tar.gz) vào thư mục backups/ (tự xóa bản >14 ngày)
./scripts/backup_db.sh
```
Có thể thêm vào `crontab -e` chạy lúc 2h sáng mỗi ngày:
```cron
0 2 * * * cd /opt/SpeakAI-Eval && ./scripts/backup_db.sh >> /var/log/speakai-backup.log 2>&1
```
