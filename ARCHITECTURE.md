# Krikbuzz Live — System Architecture

## 1. Project Overview

Krikbuzz Live is a full-stack, AI-powered live cricket match centre designed to provide real-time match updates, cricket statistics, predictions, fan interaction and AI-powered assistance.

The application follows a client-server architecture with persistent PostgreSQL storage, REST APIs, WebSocket communication and Gemini-powered AI services.

## 2. High-Level Architecture

```text
                         USERS
                           |
                           v
                  React + Vite Client
                           |
                +----------+----------+
                |                     |
                v                     v
             REST API             WebSocket
                |                     |
                v                     v
          Express Server          WebSocket Hub
                |
       +--------+---------+
       |        |         |
       v        v         v
   Auth/RBAC  Match     Predictions
              Engine
                |
          Ball Simulator
                |
                v
           Prisma ORM
                |
                v
        Neon PostgreSQL
                |
                v
           Gemini API
       +--------+---------+
       |        |         |
       v        v         v
   Commentary   Ask    Moderation
```

## 3. Technology Architecture

### Frontend

- React 19
- Vite
- Tailwind CSS
- Responsive web interface

Responsibilities:
- Display live scoreboard and match information.
- Show ball-by-ball commentary.
- Display innings scorecards and statistics.
- Allow users to submit predictions.
- Display leaderboard rankings.
- Provide fan chat.
- Provide Ask the Match interface.
- Handle WebSocket updates and reconnections.

### Backend

- Node.js
- Express 5
- Native WebSocket using `ws`
- JWT authentication
- bcryptjs
- Zod validation

Responsibilities:
- Expose REST API endpoints.
- Authenticate users and enforce roles.
- Manage match and ball data.
- Run the continuous demo simulator.
- Process predictions and leaderboard calculations.
- Moderate fan chat.
- Coordinate WebSocket communication.
- Integrate Gemini AI services.

### Database

- Neon PostgreSQL
- Prisma 7
- PostgreSQL adapter

Responsibilities:
- Persist users and authentication-related records.
- Store matches and ball-by-ball deliveries.
- Maintain predictions and chat messages.
- Store AI commentary.
- Maintain teams, players and match squad information.

## 4. Main Data Model

The database uses relational PostgreSQL tables managed through Prisma.

### Core entities

| Entity | Responsibility |
|---|---|
| User | Stores registered user information and roles |
| Match | Stores match information and status |
| Ball | Stores individual deliveries and sequence numbers |
| Prediction | Stores user predictions and scoring results |
| ChatMessage | Stores match-specific fan messages |
| AICommentary | Stores AI-generated commentary linked to deliveries |
| Team | Stores cricket team information |
| Player | Stores player names and roles |
| MatchSquadPlayer | Associates players with teams and match squads |

### Important relationships

- A match contains multiple ball records.
- Ball records belong to a specific match and have sequence numbers.
- A user can submit predictions and chat messages.
- Predictions are associated with a match, user and innings/over.
- AI commentary is associated with persisted deliveries.
- Teams contain players through squad associations.
- Match squad records connect matches, teams and players.

### Data integrity

- PostgreSQL provides persistent storage.
- Prisma manages database access.
- Unique constraints prevent duplicate records where required.
- Transactions and row locking protect critical delivery sequence allocation.
- Historical match records are preserved.
- Nullable player references support legacy matches without player-level data.

## 5. Authentication and Authorization

Krikbuzz Live uses JWT-based authentication and bcryptjs password hashing.

### Roles

**FAN**
- Access match information.
- Submit predictions.
- Participate in fan chat.
- View the leaderboard.

**ADMIN**
- Access authorized administrative operations.
- Trigger the protected match simulation endpoint.

### Authentication flow

```text
User
 |
 v
Signup / Login
 |
 v
Express Authentication
 |
 v
Password Verification
 |
 v
JWT Generation
 |
 v
Authenticated API Request
 |
 v
JWT Verification
 |
 v
Role Authorization
 |
 v
Protected Operation
```

Protected requests use:

`Authorization: Bearer <token>`

Authorization is enforced on the backend, not only through frontend visibility.

## 6. Live Match and Simulator Architecture

The official continuous demonstration match uses the match ID:

`demo`

The simulator generates deliveries and persists them in PostgreSQL.

### Delivery flow

```text
Ball Simulator
      |
      v
Generate Delivery
      |
      v
PostgreSQL Transaction
      |
      v
Allocate Sequence Number
      |
      v
Persist Ball
      |
      v
Broadcast WebSocket Event
      |
      v
Connected Clients
      |
      v
Asynchronous AI Commentary
```

### Simulator design decisions

- Target delivery interval: approximately 3 seconds.
- Sequence numbers increase monotonically.
- PostgreSQL transaction locking protects sequence allocation.
- Duplicate loops and overlapping ticks are guarded within one process.
- The `demo` match preserves its historical deliveries.
- The continuous demo advances into subsequent innings rather than overwriting old deliveries.
- Other matches follow normal match completion rules.

The production deployment should initially use a single backend simulator instance to prevent duplicate simulation loops.

## 7. WebSocket Architecture

The WebSocket server provides real-time match updates.

Connection format:

`/ws?matchId=<id>&since=<seq>`

### Connection and replay flow

```text
Client Connects
      |
      v
Subscribe to Match Room
      |
      v
Request Persisted Balls
      |
      v
Replay Balls After Last Sequence
      |
      v
Flush Buffered Live Events
      |
      v
Deduplicate by Sequence
      |
      v
Continue Live Delivery
```

### Reliability mechanisms

- Match-specific WebSocket rooms.
- Sequence-based replay.
- Replay-to-live buffering.
- Ascending event order.
- Duplicate event prevention.
- Reconnection using the last received sequence.
- Slow-client isolation.

### Event types

- `ball`
- `commentary`
- `chat`
- `leaderboard_update`

## 8. Prediction and Leaderboard Architecture

Users can predict the runs scored in an upcoming over.

Supported buckets:

- `0-5`
- `6-10`
- `11+`

### Prediction flow

```text
User Prediction
      |
      v
API Validation
      |
      v
Authentication
      |
      v
Database Persistence
      |
      v
Over Completion
      |
      v
Prediction Evaluation
      |
      v
Points Calculation
      |
      v
Leaderboard Update
```

Prediction scoring uses the implemented scoring rules:

- Exact prediction: 10 points.
- Adjacent prediction: 3 points.
- Incorrect prediction: 0 points.

Database locking and validation help prevent duplicate or conflicting prediction submissions.

## 9. Fan Chat and Moderation

The fan chat system supports match-specific conversations.

Message processing:

```text
User Message
      |
      v
Authentication
      |
      v
Input Validation
      |
      v
Rate Limiting
      |
      v
AI / Local Moderation
      |
      v
Database Persistence
      |
      v
WebSocket Broadcast
```

The moderation system uses AI-assisted checks and local validation.

If moderation cannot be completed, the system fails closed rather than silently accepting unmoderated messages.

## 10. AI Architecture

The application integrates the Google Gemini API through the backend.

The API key remains server-side.

### AI Commentary

- Triggered asynchronously after a delivery is persisted.
- Uses delivery information as context.
- Stores generated commentary when available.
- Does not block the delivery simulator.

### Ask the Match

- Receives a user's cricket-related question.
- Retrieves relevant persisted match information.
- Uses available match statistics as grounding context.
- Refuses unsupported statistics instead of inventing answers.

### Chat Moderation

- Assists in checking submitted fan messages.
- Works with local validation and rate limiting.
- Fails closed when moderation is unavailable.

### AI reliability

AI output is not treated as the authoritative source of match data. Persisted cricket records remain the source of truth.

Gemini API errors, rate limits and service outages can affect AI feature availability.

## 11. Security Architecture

Security is applied across the frontend, backend and database integration.

### Implemented security mechanisms

- bcryptjs password hashing.
- JWT authentication.
- Backend role-based authorization.
- Request validation.
- CORS origin restrictions.
- Rate limiting.
- WebSocket origin validation.
- JSON request-size limits.
- Secure environment-variable configuration.
- Database transaction protection.

### Secret management

The following credentials must remain private:

- `DATABASE_URL`
- `JWT_SECRET`
- `GEMINI_API_KEY`

Private environment files must never be committed to GitHub.

Production secrets should be configured through the backend hosting provider's private environment settings.

## 12. Scalability and Trade-offs

### Current architecture

The application is designed around a single persistent backend process and PostgreSQL database.

This supports:
- Centralized sequence allocation.
- Persistent match history.
- Simple WebSocket room management.
- One continuous simulator loop.

### Scaling considerations

At higher concurrent traffic:

- WebSocket fan-out may require horizontal scaling.
- Shared pub/sub such as Redis can distribute events across backend instances.
- Shared rate-limit storage can replace in-memory rate limits.
- Database connection pooling can improve connection management.
- AI requests may need queues, retries and quota management.

### Trade-offs

| Decision | Reason |
|---|---|
| PostgreSQL | Reliable relational persistence and transactions |
| Prisma | Structured database access and schema management |
| WebSockets | Low-latency live match updates |
| Single simulator process | Avoid duplicate demo deliveries |
| Asynchronous AI commentary | Prevent AI latency from blocking match simulation |
| Grounded Ask the Match | Reduce unsupported AI answers |
| Server-side secrets | Protect API credentials |

## 13. Future Improvements

Potential improvements include:

- Redis pub/sub for multi-instance WebSocket broadcasting.
- Distributed simulator coordination.
- AI innings summaries with key highlights.
- Push notifications for wickets.
- Offline-capable PWA scorecards.
- Voice-based Ask the Match.
- Improved AI commentary retry and recovery.
- Advanced analytics and match predictions.

These are future enhancements unless separately implemented and verified.

## 14. Deployment Architecture

The intended production arrangement is:

```text
                  Public Users
                       |
                       v
              HTTPS Frontend
                  (Vercel)
                       |
                       v
              HTTPS REST / WSS
                       |
                       v
           Persistent Node.js Backend
                       |
                +------+------+
                |             |
                v             v
          Neon PostgreSQL   Gemini API
```

Production requirements:

- Persistent backend hosting with WebSocket support.
- A single simulator instance initially.
- Secure HTTPS and WSS communication.
- Restricted frontend origin.
- Private backend environment variables.
- Existing Neon database preserved.
- Public health endpoint verification.
- Public-link testing in an incognito browser.

## 15. Conclusion

Krikbuzz Live combines a persistent cricket match engine, real-time WebSocket communication, user predictions, fan chat, authentication and grounded AI features.

Its architecture prioritizes reliable match data, secure backend operations, real-time delivery and responsible AI integration.