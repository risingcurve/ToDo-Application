# RisingCurve Tasks

RisingCurve Tasks is a focused workspace for planning, prioritizing, and demonstrating task flow. It uses a small Express API, a vanilla JavaScript frontend, and pluggable local storage: JSON for quick development or SQLite for safer single-node deployments.

## Features
- Account signup, login, logout, expiring sessions, and PBKDF2 password hashing
- Rate-limited auth endpoints and production-safe demo workspace behavior
- Task create, edit, delete, completion toggle, search, sort, and filtering
- Priority, due date, overdue detection, summary metrics, and completion progress
- Grid/list task views with responsive controls and accessible modals
- CSV export for the currently visible task set
- Self-contained UI assets with no external font or icon CDN dependency

## Stack
- Frontend: HTML, CSS, vanilla JavaScript
- Backend: Node.js, Express, CORS
- Storage: pluggable JSON or SQLite storage
- Verification: `node:test`, Supertest, static UI smoke checks

## Getting Started
Use Node.js 20 or newer.

Install dependencies:

```bash
npm install
```

Start the app:

```bash
npm start
```

Open `http://localhost:3000`, then use the demo workspace or create a local account.

Run tests:

```bash
npm test
```

Run with the production-oriented SQLite defaults:

```bash
NODE_ENV=production STORAGE_DRIVER=sqlite ENABLE_DEMO=false npm start
```

## Runtime Configuration
Use `.env.example` as a reference for shell variables or your process manager.

- `PORT`: server port. Defaults to `3000`.
- `DATA_DIR`: base runtime data directory for JSON files and the default SQLite database. Defaults to ignored `data/`.
- `STORAGE_DRIVER`: `json` or `sqlite`. Defaults to `json` for backwards-compatible local development.
- `SQLITE_PATH`: SQLite database path when `STORAGE_DRIVER=sqlite`. Defaults to `DATA_DIR/risingcurve.sqlite`.
- `SESSION_TTL_MS`: session lifetime in milliseconds. Defaults to 24 hours.
- `SESSION_CLEANUP_INTERVAL_MS`: interval for pruning expired sessions. Defaults to 1 hour and is clamped to at least 5 minutes.
- `AUTH_RATE_LIMIT_MAX`: max attempts per auth endpoint per window. Defaults to `30`.
- `AUTH_RATE_LIMIT_WINDOW_MS`: auth rate-limit window in milliseconds. Defaults to 15 minutes.
- `TRUST_PROXY`: enables Express proxy trust for deployments behind a trusted reverse proxy. Set to `true`, a hop count, or an Express trust proxy subnet value only when proxy headers are controlled by your infrastructure.
- `ENABLE_DEMO`: set to `false` to disable demo login locally. Demo login is disabled by default when `NODE_ENV=production`.
- `ALLOWED_ORIGINS`: comma-separated CORS allowlist for production API access.

Numeric settings must be base-10 positive safe integers. `PORT` must also be within `1-65535`. Unsafe, fractional, non-decimal, out-of-range, or timer-overflowing values fall back to the defaults.
`ALLOWED_ORIGINS` entries are normalized to URL origins, so trailing paths or slashes are ignored and invalid entries are skipped.

The root-level `users.json`, `sessions.json`, and `tasks.json` files are sanitized placeholders. Runtime JSON data is written only under ignored `data/`. When `STORAGE_DRIVER=sqlite`, users, tasks, and sessions are persisted in normalized SQLite tables under `SQLITE_PATH`. For revenue-bearing deployments, use SQLite as a safer single-node step before moving to Postgres.

## Docker
Build the image:

```bash
docker build -t risingcurve-tasks .
```

Run it with durable app data:

```bash
docker run --rm -p 3000:3000 \
  -v risingcurve-data:/app/data \
  -e ALLOWED_ORIGINS=https://your-domain.example \
  risingcurve-tasks
```

The Docker image defaults to `NODE_ENV=production`, `STORAGE_DRIVER=sqlite`, `SQLITE_PATH=/app/data/risingcurve.sqlite`, and `ENABLE_DEMO=false`.

For another-machine Docker Compose deployment, see [docs/DOCKER_DEPLOYMENT.md](docs/DOCKER_DEPLOYMENT.md).

## SQLite Maintenance
Create a consistent SQLite backup from `SQLITE_PATH`:

```bash
npm run backup:sqlite
```

Verify a backup before relying on it:

```bash
npm run verify:sqlite -- backups/risingcurve-2026-05-14T120000Z.sqlite
```

Restore into the configured `SQLITE_PATH`:

```bash
npm run restore:sqlite -- backups/risingcurve-2026-05-14T120000Z.sqlite --force
```

Restore refuses to overwrite an existing database unless `--force` or `RESTORE_OVERWRITE=true` is provided. When forced, it first saves the existing target as a `.pre-restore-*.bak` file.

## CI
`.github/workflows/ci.yml` runs `npm ci`, `npm test`, and `npm audit` on Node.js 20 and 22 for pushes to `main` and pull requests.

## API Surface
- `GET /health`
- `POST /signup`
- `POST /login`
- `POST /logout`
- `POST /demo-login`
- `GET /tasks`
- `GET /tasks/stats`
- `GET /tasks/:id`
- `POST /tasks`
- `PUT /tasks/:id`
- `PATCH /tasks/:id/toggle`
- `DELETE /tasks/:id`

Task write payloads accept `dueDate` as empty, `null`, `YYYY-MM-DD`, or an ISO 8601 datetime with a timezone such as `2026-05-09T09:00:00.000Z`. Ambiguous natural-language date strings are rejected.

## Project Notes
This prototype is intentionally dependency-light and keeps persistence local for fast demos. SQLite is available through the storage adapter for safer single-node persistence; for multi-instance production use, replace it with Postgres, move sessions into a durable shared store, and serve behind HTTPS with a production CORS allowlist.
