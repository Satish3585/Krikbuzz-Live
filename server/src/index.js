import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';

import authRoutes from './routes/auth.js';
import matchRoutes from './routes/matches.js';
import predictionRoutes from './routes/predictions.js';
import chatRoutes from './routes/chat.js';
import askRoutes from './routes/ask.js';
import { attachWebSocketServer } from './lib/wsHub.js';
import { createCorsOptions, jsonErrorHandler } from './lib/security.js';
import { startDemoSimulator } from './services/ballSimulator.js';

const app = express();

// Trust proxy only when explicitly configured (e.g. TRUST_PROXY=1 behind reverse proxy)
if (process.env.TRUST_PROXY) {
  app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? true : Number(process.env.TRUST_PROXY) || 1);
}

app.use(helmet());
app.use(cors(createCorsOptions()));
app.use(express.json({ limit: '64kb' }));
app.use(morgan('dev'));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api/matches', matchRoutes);
app.use('/api/matches', predictionRoutes);
app.use('/api/matches', chatRoutes);
app.use('/api/matches', askRoutes);

// Central JSON error handler (never leaks stack traces or internal details)
app.use(jsonErrorHandler);

const server = http.createServer(app);
attachWebSocketServer(server);

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  startDemoSimulator().catch((err) => console.error('Failed to start simulator:', err));
});
