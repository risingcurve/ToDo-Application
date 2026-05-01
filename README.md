# RisingCurve Tasks

RisingCurve Tasks is a focused workspace prototype for planning, prioritizing, and demonstrating task flow without a database dependency. It uses a small Express API, a vanilla JavaScript frontend, and local JSON storage under an ignored `data/` directory.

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
- Storage: local JSON files in `data/`
- Verification: `node:test`, Supertest, static UI smoke checks

## Getting Started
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

## Runtime Configuration
Use `.env.example` as a reference for shell variables or your process manager.

- `PORT`: server port. Defaults to `3000`.
- `DATA_DIR`: local JSON storage directory. Defaults to ignored `data/`.
- `SESSION_TTL_MS`: session lifetime in milliseconds. Defaults to 24 hours.
- `AUTH_RATE_LIMIT_MAX`: max attempts per auth endpoint per window. Defaults to `30`.
- `AUTH_RATE_LIMIT_WINDOW_MS`: auth rate-limit window in milliseconds. Defaults to 15 minutes.
- `ENABLE_DEMO`: set to `false` to disable demo login locally. Demo login is disabled by default when `NODE_ENV=production`.
- `ALLOWED_ORIGINS`: comma-separated CORS allowlist for production API access.

The root-level `users.json`, `sessions.json`, and `tasks.json` files are sanitized placeholders. Runtime data is written only under ignored `data/`.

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

## Project Notes
This prototype is intentionally dependency-light and keeps persistence local for fast demos. For production use, replace JSON storage with a database, move sessions into a durable store, and serve behind HTTPS with a production CORS allowlist.
