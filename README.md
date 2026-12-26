# Krikbuzz Live

A full-stack live cricket match centre featuring real-time WebSocket ball-by-ball updates, PostgreSQL persistence, over-by-over predictions with a live leaderboard, rate-limited fan chat with AI moderation, asynchronous AI commentary, and grounded **Ask the Match** Q&A.

## Architecture

- **Frontend (`client/`)**: React 19, Vite, Tailwind CSS — responsive match centre with live scoreboard, innings scorecard, commentary timeline, charts, predictions, leaderboard, fan chat, and grounded AI assistant.
- **Backend (`server/`)**: Node.js (ESM), Express 5, `ws` WebSocket server — REST API, JWT authentication/RBAC, PostgreSQL row-locked ball simulator, prediction scoring engine, rate-limited chat moderation, and grounded AI helpers.
- **Database**: PostgreSQL accessed via Prisma 7 (`@prisma/adapter-pg`).

```text
React Client (Vite)
  ├── REST API (/api/*) ──► Express 5 Server ──► Prisma / PostgreSQL
  └── WebSocket (/ws)   ◄── wsHub (replay + live fan-out)
                                 ▲
                        Ball Simulator (3s) + Async Gemini AI
```

## Technology Stack

- **Frontend**: React 19, Vite 8, Tailwind CSS 4, `oxlint`
- **Backend**: Node.js 24, Express 5, `ws`, `zod`, `bcryptjs`, `jsonwebtoken`, `helmet`, `cors`, `morgan`
- **Database & ORM**: PostgreSQL (Neon or local Postgres), Prisma 7
- **AI**: Google Gemini API (`gemini-2.5-flash` configurable via `GEMINI_MODEL`)

## Environment Variables

Copy `server/.env.example` to `server/.env` and fill in your own values (never commit `.env`):

```env
PORT=5000
CLIENT_URL=http://localhost:5173
DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DATABASE?sslmode=require
JWT_SECRET=replace-with-a-strong-random-secret
GEMINI_API_KEY=replace-with-your-gemini-api-key
GEMINI_MODEL=gemini-2.5-flash
```

Optional frontend variable in `client/.env`:

```env
VITE_API_URL=http://localhost:5000
```

> **Note on `GEMINI_API_KEY`**: If omitted, chat moderation intentionally fails closed (`503`), ball commentary is skipped without saving fake AI text, and supported Ask the Match questions fall back to deterministic statistics computed strictly from PostgreSQL.

## Setup & Running Locally

### 1. Install dependencies

```bash
cd server
npm install

cd ../client
npm install
```

### 2. Database setup (Prisma)

Run from `server/`:

```bash
npx prisma --config=prisma7.config.ts validate
npx prisma --config=prisma7.config.ts migrate deploy
npx prisma --config=prisma7.config.ts generate
```

### 3. Start the application

In terminal 1 (`server/`):

```bash
npm run dev
```

In terminal 2 (`client/`):

```bash
npm run dev
```

The backend runs on `http://localhost:5000` (with WebSocket endpoint `ws://localhost:5000/ws`) and the frontend runs on `http://localhost:5173`.

## API Endpoints

| Method & Path | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | Public | Health check (`{ status: "ok" }`) |
| `POST /api/auth/signup` | Public | Register a new `FAN` account (`201`, `409` on duplicate email) |
| `POST /api/auth/login` | Public | Authenticate user and receive JWT (`200`, `401` on invalid credentials) |
| `GET /api/auth/me` | `FAN` / `ADMIN` | Return authenticated user profile |
| `GET /api/matches` | Public | List matches with `lastSeq` and computed `scoreboard` |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Replay balls with `seq > since` in ascending order |
| `POST /api/matches/:id/simulate` | `ADMIN` | Persist and broadcast the next delivery (`201`, `409` if match completed) |
| `POST /api/matches/:id/predictions` | `FAN` / `ADMIN` | Submit over-run bucket prediction (`0-5`, `6-10`, `11+`) before over starts (`201`, `409` on duplicate/locked) |
| `GET /api/matches/:id/leaderboard` | Public | Persisted prediction leaderboard sorted descending with standard competition ties |
| `POST /api/matches/:id/chat` | `FAN` / `ADMIN` | Post moderated chat message (5 msgs / 10s per user; `429` rate limit, `422` abusive, `503` moderation unavailable) |
| `GET /api/matches/:id/chat` | Public | Fetch recent match-specific chat messages |
| `POST /api/matches/:id/ask` | Public | Ask grounded questions about the match's stored statistics |

## WebSocket Protocol & Reconnect Behavior

Connect to:

```text
ws://localhost:5000/ws?matchId=<id>&since=<seq>
```

- Subscribes the client to the match room before querying PostgreSQL so live balls arriving during replay are buffered.
- Replays all persisted balls with `seq > since` in strict ascending order.
- Flushes buffered live balls sorted ascending and deduplicated by `seq` before switching to live delivery.
- Event types: `ball`, `commentary`, `chat`, `leaderboard_update`.
- Clients track `lastSeq` and automatically reconnect with `since=<lastSeq>` without duplicates or missing deliveries.
- Stalled clients exceeding the 1 MB write buffer guard are isolated and disconnected so they cannot block healthy clients.

## Simulator Behavior

- Automatically ensures the `demo` match exists and persists one delivery every `3000ms` (guarded by `isStarting` and `isTicking` against duplicate timers or overlapping ticks).
- Serializes sequence allocation and ball writes per match via `SELECT "id", "status" FROM "Match" WHERE "id" = $1 FOR UPDATE` inside a PostgreSQL transaction.
- Transitions cleanly from innings `1` to innings `2` after 120 legal balls and marks the match `COMPLETED` (stopping the simulator) after innings `2` reaches 120 legal balls — never wrapping back into innings `1`.
- Broadcasts each persisted ball immediately over WebSockets, then runs AI commentary asynchronously (`AICommentary` deduplicated by unique `ballId`).

## Testing

Run all real PostgreSQL + WebSocket integration suites from the root or `server/`:

```bash
npm test
```

Individual suites (from `server/`):

- `node --test tests/m2-live-feed.test.js` — Sequence integrity, concurrency, scoreboard math, extras, innings separation
- `node --test tests/m3-realtime.test.js` — 50-client fan-out latency, replay-to-live buffering, reconnect, match isolation
- `node --test tests/m4-predictions.test.js` — Validation, locking, concurrency, scoring, extras, leaderboard ties
- `node --test tests/m5-chat.test.js` — Persistence, WS broadcast, rate limiting, fail-closed AI moderation, isolation
- `node --test tests/m6-ai.test.js` — Async commentary, deduplication, failure safety, grounded Ask, hallucination rejection
- `node --test tests/m7-contract.test.js` — Official REST contract verification and innings-2 completion (no wrap-around)

Frontend build & lint (from `client/`):

```bash
npm run build
npm run lint
```

## Known Limitations

- **`GEMINI_API_KEY` not configured in local environment**: live non-abusive chat returns `503` (fail-closed) and AI commentary rows are not created until a valid key is provided in `server/.env`.
- **Single-instance in-memory state**: WebSocket rooms and chat rate limits live in Node.js memory; horizontal scaling across multiple instances would require a shared store/pub-sub adapter (e.g., Redis).
- **Remote database latency**: when using a remote Neon PostgreSQL region, individual DB commit transactions reflect network RTT (~1–2.7s), whereas commit-to-client WebSocket fan-out is measured at 5–6ms.
- **No individual player dataset**: demo stream deliveries do not carry batter/bowler identities, so Ask the Match intentionally refuses player-level stat questions.
