# Krikbuzz Live — AI-Powered Live Cricket Match Centre

Krikbuzz Live is a full-stack cricket match centre that brings live ball-by-ball updates, match statistics, predictions, fan interaction and AI-powered cricket assistance together in one application.

The project combines a React frontend, Node.js and Express backend, PostgreSQL database, WebSockets, and Google Gemini AI to deliver an interactive cricket experience.

Project Links

Resource

Link

Live Application --> https://krikbuzz-live-rose-ten.vercel.app/

GitHub Repository --> https://github.com/Satish3585/Krikbuzz-Live


Demo information: The application currently uses a continuous cricket ball simulator for demonstration. It does not consume an official live cricket data feed.

## Features

- **Live Match Centre:** Real-time scoreboard, innings information and ball-by-ball commentary.
- **Live Updates:** WebSocket-based delivery updates with sequence tracking, replay and reconnect support.
- **Detailed Scorecard:** Innings-wise batting and bowling statistics, extras, fall of wickets, partnerships and current crease information for player-enabled matches.
- **Match Statistics:** Over summaries, target calculations, required run rate and match result information.
- **Predictions:** Users can predict runs scored in an upcoming over using the supported prediction buckets.
- **Leaderboard:** Persistent prediction scoring and ranked leaderboard.
- **Fan Chat:** Match-specific chat with AI-assisted moderation and rate limiting.
- **AI Commentary:** Asynchronous AI-generated delivery commentary when the Gemini service is available.
- **Ask the Match:** Questions answered using persisted match information and grounded statistics.
- **Authentication and Roles:** JWT authentication with FAN and ADMIN roles.
- **Continuous Demo Match:** Official `demo` match with automatically generated deliveries.

## Architecture

Krikbuzz Live follows a full-stack client-server architecture.

```text
                 Users / Web Browsers
                         |
                         v
              React + Vite Frontend
                         |
              REST API + WebSocket
                         |
                         v
              Node.js + Express API
                         |
          +--------------+--------------+
          |              |              |
          v              v              v
      Authentication  Match Engine   WebSocket Hub
          |              |              |
          v              v              |
       JWT/RBAC       Ball Simulator    |
                         |              |
                         v              |
                    Prisma ORM          |
                         |              |
                         v              |
                  Neon PostgreSQL      |
                         |              |
                         +--------------+
                         |
                         v
                  Gemini API
             Commentary / Ask / Moderation
```

### Frontend

- React 19
- Vite
- Tailwind CSS
- Responsive match-centre interface

### Backend

- Node.js
- Express 5
- Native WebSocket implementation using `ws`
- JWT authentication
- bcryptjs password hashing
- Zod validation
- Helmet and CORS security middleware

### Database

- PostgreSQL
- Neon PostgreSQL
- Prisma 7
- PostgreSQL adapter

### AI Integration

- Google Gemini API
- AI-generated ball commentary
- Grounded Ask the Match responses
- Chat moderation

## Technology Stack

| Layer | Technologies |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS |
| Backend | Node.js, Express 5 |
| Database | PostgreSQL, Neon |
| ORM | Prisma 7 |
| Authentication | JWT, bcryptjs |
| Realtime | WebSocket (`ws`) |
| AI | Google Gemini API |
| Validation | Zod |
| Security | Helmet, CORS, rate limiting |

## Project Structure

```text
Krikbuzz-Live/
|
|-- client/
|   |-- src/
|   |-- public/
|   |-- package.json
|   `-- vite.config.js
|
|-- server/
|   |-- prisma/
|   |-- src/
|   |-- tests/
|   |-- .env.example
|   |-- prisma7.config.ts
|   `-- package.json
|
|-- .gitignore
|-- package.json
|-- README.md
`-- ARCHITECTURE.md
```

*The exact source folders may include additional files and modules.*

## Environment Variables

The backend requires environment variables configured locally or through the deployment provider's private environment settings.

Create `server/.env` using `server/.env.example` as a reference.

```env
PORT=5000
CLIENT_URL=http://localhost:5173

DATABASE_URL=postgresql://USER:PASSWORD@HOST:5432/DATABASE?sslmode=require

JWT_SECRET=replace_with_a_long_random_secret

GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-3.5-flash-lite
```

Optional frontend configuration:

```env
VITE_API_URL=http://localhost:5000
```

### Environment Security

- Never commit `.env` files.
- Never expose database credentials, JWT secrets or Gemini API keys in frontend code.
- Never place private credentials in `VITE_` environment variables.
- Configure production secrets only in the backend hosting provider's private environment settings.
- Use a strong, randomly generated JWT secret.
- Use HTTPS and WSS in production.

## Local Setup

### Prerequisites

- Node.js
- npm
- PostgreSQL database or Neon PostgreSQL account
- Google Gemini API key for AI features

### 1. Clone the repository

```bash
git clone https://github.com/Satish3585/Krikbuzz-Live.git
cd Krikbuzz-Live
```

### 2. Install backend dependencies

```bash
cd server
npm install
```

### 3. Configure backend environment

Copy `.env.example` to `.env` and configure your local database connection and other required values.

Never commit the resulting `.env` file.

### 4. Configure the database

From the `server/` directory:

```bash
npx prisma --config=prisma7.config.ts validate
npx prisma --config=prisma7.config.ts migrate deploy
npx prisma --config=prisma7.config.ts generate
```

Use an appropriately configured database. Review pending migrations before applying them to any existing production database.

### 5. Start the backend

From `server/`:

```bash
npm run dev
```

The default backend address is:

```text
http://localhost:5000
```

### 6. Install frontend dependencies

Open another terminal:

```bash
cd client
npm install
```

### 7. Start the frontend

```bash
npm run dev
```

The default frontend address is:

```text
http://localhost:5173
```

## API Endpoints

The following endpoints implement the application's REST API contract.

| Method | Endpoint | Authentication | Description |
|---|---|---|---|
| GET | `/api/health` | Public | Backend health check |
| POST | `/api/auth/signup` | Public | Register a new FAN account |
| POST | `/api/auth/login` | Public | Authenticate and receive JWT |
| GET | `/api/auth/me` | FAN / ADMIN | Get authenticated user profile |
| GET | `/api/matches` | Public | List available matches |
| GET | `/api/matches/:id` | Public | Get match details and scoreboard |
| GET | `/api/matches/:id/balls?since=<seq>` | Public | Retrieve persisted deliveries after a sequence number |
| GET | `/api/matches/:id/scorecard` | Public | Get innings scorecard and match details |
| POST | `/api/matches/:id/simulate` | ADMIN | Simulate and persist the next delivery |
| POST | `/api/matches/:id/predictions` | FAN / ADMIN | Submit an over-run prediction |
| GET | `/api/matches/:id/leaderboard` | Public | Retrieve prediction leaderboard |
| POST | `/api/matches/:id/chat` | FAN / ADMIN | Submit a moderated chat message |
| GET | `/api/matches/:id/chat` | Public | Retrieve recent match chat |
| POST | `/api/matches/:id/ask` | Public | Ask a grounded question about the match |

### Authentication

Protected API requests use a Bearer JWT:

```http
Authorization: Bearer YOUR_JWT_TOKEN
```

The application uses server-side role checks for FAN and ADMIN permissions.

### Prediction Buckets

Supported prediction buckets:

- `0-5`
- `6-10`
- `11+`

Predictions are subject to match and over validation.

## WebSocket Protocol

Connect to the WebSocket endpoint:

```text
ws://localhost:5000/ws?matchId=<id>&since=<seq>
```

Production uses the secure `wss://` protocol.

### Reconnection and Replay

The realtime system supports:

- Match-specific WebSocket rooms.
- Persisted delivery replay using sequence numbers.
- Strictly increasing delivery sequence numbers.
- Replay-to-live buffering.
- Deduplication during replay and live transitions.
- Client reconnection using the last received sequence number.
- Isolation of slow WebSocket clients.

The client reconnects using its latest known sequence number to recover missed deliveries.

### Event Types

The WebSocket system supports:

- `ball`
- `commentary`
- `chat`
- `leaderboard_update`

## Match Simulator

The official demonstration match uses the match ID:

```text
demo
```

Simulator behavior:

- Automatically generates and persists new deliveries.
- Targets an interval of approximately 3 seconds between deliveries.
- Uses database-backed sequence allocation and transaction locking.
- Preserves historical deliveries.
- Uses monotonically increasing sequence numbers.
- Advances into subsequent innings without overwriting historical match data.
- Prevents duplicate simulator loops and overlapping ticks within one backend process.
- Broadcasts persisted deliveries through WebSockets.
- Generates AI commentary asynchronously when the Gemini API is available.

The `demo` match has special continuous-loop behavior. Other matches follow normal match completion rules.

**Production requirement:** Run a single backend simulator instance unless distributed coordination is implemented. The public deployment must be monitored to verify continuous delivery.

## AI Features

### AI Commentary

Gemini generates short commentary based on persisted delivery information.

Commentary is processed asynchronously so that AI response latency does not block the delivery simulator.

### Ask the Match

Users can ask questions about the match.

Responses are grounded in available persisted match information. Unsupported statistics should not be invented.

### AI Moderation

Fan chat messages are checked through moderation logic, including local validation and AI-assisted moderation.

When moderation cannot be completed, the application is designed to fail closed rather than silently accept unmoderated messages.

### AI Usage

AI tools were used during development for:

- Code assistance and debugging.
- Backend and frontend implementation support.
- Database and API integration assistance.
- Test development and troubleshooting.
- Gemini API integration for commentary, Q&A and moderation.

The application uses Gemini at runtime for its AI-powered features. AI-generated content is handled separately from the authoritative persisted cricket data.

## Testing

Backend integration and contract tests cover the following areas:

| Test Suite | Coverage |
|---|---|
| M2 Live Feed | Sequence integrity, persistence, concurrency and scoreboard calculations |
| M3 Realtime | WebSocket fan-out, replay, reconnect and match isolation |
| M4 Predictions | Validation, concurrency, scoring and leaderboard |
| M5 Chat | Persistence, moderation, rate limiting and isolation |
| M6 AI | Commentary, grounded Ask and moderation behavior |
| M7 Contract | REST API contract and match lifecycle |
| M8 Completion | Innings and match completion rules |
| M9 Security | CORS, authentication boundaries and security behavior |
| M10 Player Scorecard | Player-aware simulator and scorecard calculations |

Run backend tests from `server/`:

```bash
npm test
```

Frontend production build:

```bash
cd client
npm run build
```

Frontend lint:

```bash
npm run lint
```

Test results should be recorded from the actual final test run before submission.

## Known Limitations and Trade-offs

- **Gemini availability:** AI commentary and moderation depend on external API availability and quota. Commentary may be unavailable during provider errors or rate limits.
- **Realtime scaling:** WebSocket rooms and rate-limit state are maintained in application memory. Multiple backend instances require shared state and pub/sub coordination.
- **Simulator coordination:** The continuous simulator is designed for a single backend process unless distributed leader coordination is added.
- **Legacy match data:** Historical matches without player references cannot display fabricated player-level statistics.
- **Network latency:** Remote database transactions depend on database region and network conditions.
- **Production verification:** Deployment-specific performance, availability and public-link behavior must be verified against the live environment.

## Security

Security measures include:

- Password hashing using bcryptjs.
- JWT-based authentication.
- Server-side authorization and role validation.
- Input validation.
- CORS origin restrictions.
- Request rate limiting.
- WebSocket origin validation.
- JSON request-size limits.
- Secure environment-variable handling.
- Database-backed persistence.

Never publish real credentials, API keys, database URLs, JWT secrets or private keys.

## Project Status

This project is being developed for the Indian Open AI Hackathon.

The repository's feature status and public deployment status should be updated after final regression testing and live-link verification.

Developer

Satish Raju Yadav

GitHub: @Satish3585

Project: Krikbuzz Live

## License

Add the appropriate license before public distribution.