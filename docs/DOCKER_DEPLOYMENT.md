# Docker Deployment

This guide is for deploying RisingCurve Tasks on another Linux machine with Docker Compose.

## 1. Install Runtime

On Ubuntu or Debian:

```bash
sudo apt update
sudo apt install -y git docker.io docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
```

Log out and back in after adding your user to the `docker` group.

## 2. Clone Repository

```bash
git clone https://github.com/risingcurve/ToDo-Application.git risingcurve-tasks
cd risingcurve-tasks
```

## 3. Configure Production Env

```bash
cp .env.production.example .env.production
nano .env.production
```

Set at least:

```bash
ALLOWED_ORIGINS=https://your-domain.example
TRUST_PROXY=1
```

If you are testing only on the server itself, `ALLOWED_ORIGINS=http://127.0.0.1:3000` is enough.

## 4. Start App

```bash
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3000/health
```

Expected health response:

```json
{"status":"ok"}
```

The app stores SQLite data in the named Docker volume `risingcurve-tasks-data`.

## 5. Public Access

The default Compose port binding is private:

```yaml
127.0.0.1:3000:3000
```

Recommended setup is a reverse proxy on the same machine. Minimal Nginx example:

```nginx
server {
  listen 80;
  server_name your-domain.example;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

Use HTTPS before accepting real user data. Certbot or Caddy are the fastest paths.

For direct LAN or temporary public testing, edit `compose.yaml`:

```yaml
ports:
  - "0.0.0.0:3000:3000"
```

Then open the firewall only if you understand the exposure:

```bash
sudo ufw allow 3000/tcp
```

## 6. Backups

Create and verify a backup inside the persistent volume:

```bash
docker compose exec app npm run backup:sqlite
docker compose exec app npm run verify:sqlite -- /app/data/backups/<backup-file>.sqlite
```

Copy backups out of the Docker volume:

```bash
mkdir -p backups
docker run --rm \
  -v risingcurve-tasks-data:/data \
  -v "$PWD/backups:/out" \
  busybox sh -c 'cp -a /data/backups/. /out/'
```

Run this daily from cron or your hosting provider's scheduler. Off-machine backups matter.

## 7. Restore

Stop the app before replacing the live database:

```bash
docker compose stop app
docker run --rm \
  -v risingcurve-tasks-data:/app/data \
  -w /app \
  risingcurve-tasks:latest \
  npm run restore:sqlite -- /app/data/backups/<backup-file>.sqlite --force
docker compose up -d
```

## 8. Update Deployment

```bash
git pull --ff-only origin master
docker compose up -d --build
docker compose ps
curl -fsS http://127.0.0.1:3000/health
```

## 9. Useful Commands

```bash
docker compose logs -f app
docker compose restart app
docker compose down
docker volume inspect risingcurve-tasks-data
```
