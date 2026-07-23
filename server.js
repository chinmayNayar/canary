'use strict';
require('dotenv').config();

const express    = require('express');
const cors       = require('cors');
const NodeCache  = require('node-cache');
const { aggregate } = require('./aggregator');

const app   = express();
const cache = new NodeCache({ stdTTL: parseInt(process.env.CACHE_TTL_SECONDS || '55') });
const PORT  = parseInt(process.env.PORT || '4000');
const POLL  = parseInt(process.env.POLL_INTERVAL_MS || '60000');

// ── CORS — allow the dashboard origin only ────────────────────────────
const ALLOWED_ORIGINS = [
  'http://localhost:3000',
  'http://localhost:8080',
  // Add your dashboard serving origin here:
  // 'https://canary.indigo.internal',
];
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
    cb(new Error(`CORS: ${origin} not allowed`));
  },
}));
app.use(express.json());

// ── BACKGROUND POLLING ────────────────────────────────────────────────
let lastPayload = null;
let pollError   = null;

async function poll() {
  try {
    console.log(`[${new Date().toISOString()}] Polling all sources...`);
    const payload = await aggregate();
    cache.set('live', payload);
    lastPayload = payload;
    pollError   = null;
    console.log(`[${new Date().toISOString()}] Poll complete. Errors: ${payload.errors.length}`);
    if (payload.errors.length) console.warn('  Source errors:', payload.errors);
  } catch (err) {
    pollError = err.message;
    console.error(`[${new Date().toISOString()}] Poll failed:`, err.message);
  }
}

// Initial poll immediately, then every POLL ms
poll();
setInterval(poll, POLL);

// ── ROUTES ────────────────────────────────────────────────────────────

/**
 * GET /api/live
 * Returns cached aggregated payload for the dashboard.
 * Dashboard polls this every 60 s.
 */
app.get('/api/live', (req, res) => {
  const cached = cache.get('live');
  if (cached) return res.json({ ok: true, data: cached });
  if (lastPayload) return res.json({ ok: true, data: lastPayload, stale: true });
  if (pollError) return res.status(503).json({ ok: false, error: pollError });
  res.status(503).json({ ok: false, error: 'Poll not yet complete, try again in a few seconds' });
});

/**
 * GET /api/health
 * Liveness probe for k8s / OCP deployment.
 */
app.get('/api/health', (req, res) => {
  res.json({
    ok:        true,
    uptime:    process.uptime(),
    lastPoll:  lastPayload?.ts || null,
    pollError: pollError || null,
  });
});

/**
 * POST /api/poll
 * Force an immediate re-poll (useful for testing).
 * Protect this endpoint in production with a secret header.
 */
app.post('/api/poll', async (req, res) => {
  const secret = req.headers['x-poll-secret'];
  if (process.env.POLL_SECRET && secret !== process.env.POLL_SECRET) {
    return res.status(403).json({ ok: false, error: 'Forbidden' });
  }
  await poll();
  res.json({ ok: true, data: cache.get('live') });
});

app.listen(PORT, () => {
  console.log(`IndiGo Canary Proxy running on :${PORT}`);
  console.log(`Poll interval: ${POLL}ms`);
});
