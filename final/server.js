'use strict';
require('dotenv').config();

const express   = require('express');
const cors      = require('cors');
const NodeCache = require('node-cache');
const { aggregate } = require('./aggregator');
const akamai        = require('./clients/akamai');

const app   = express();
const cache = new NodeCache({ stdTTL: parseInt(process.env.CACHE_TTL_SECONDS || '55') });
const PORT  = parseInt(process.env.PORT || '4000');
const POLL  = parseInt(process.env.POLL_INTERVAL_MS || '60000');

// Open CORS for local dev — tighten before prod
app.use(cors({ origin: '*' }));
app.use(express.json());

// ── STATE ──────────────────────────────────────────────────────────────
let lastPayload    = null;
let pollError      = null;
let credCheckResult = null;

// ── STARTUP: verify Akamai creds immediately ───────────────────────────
(async () => {
  console.log('\n══════════════════════════════════════════');
  console.log('  IndiGo Canary Proxy starting...');
  console.log('══════════════════════════════════════════');
  console.log(`  Host:         ${process.env.AKAMAI_HOST}`);
  console.log(`  Client token: ${process.env.AKAMAI_CLIENT_TOKEN?.slice(0,20)}...`);
  console.log('  Verifying Akamai credentials...');

  credCheckResult = await akamai.verifyCredentials();
  if (credCheckResult.ok) {
    console.log(`  ✅ Akamai auth OK${credCheckResult.username ? ` — ${credCheckResult.username}` : ''}`);
    if (credCheckResult.note) console.log(`     ${credCheckResult.note}`);
  } else {
    console.error(`  ❌ Akamai auth FAILED: ${credCheckResult.error}`);
    console.error('     Check your AKAMAI_* values in .env');
  }
  console.log('══════════════════════════════════════════\n');
})();

// ── BACKGROUND POLL ────────────────────────────────────────────────────
async function poll() {
  try {
    console.log(`[${new Date().toISOString()}] Polling all sources...`);
    const payload = await aggregate();
    cache.set('live', payload);
    lastPayload = payload;
    pollError   = null;
    const srcOk  = Object.keys(payload.nodeHealth).length;
    console.log(`[${new Date().toISOString()}] Poll done. Errors: ${payload.errors.length}`);
    if (payload.errors.length) {
      payload.errors.forEach(e => console.warn('  ⚠', e));
    }
  } catch (err) {
    pollError = err.message;
    console.error(`Poll failed: ${err.message}`);
  }
}

poll();
setInterval(poll, POLL);

// ── ROUTES ─────────────────────────────────────────────────────────────

// Main live data endpoint — polled by dashboard every 60 s
app.get('/api/live', (req, res) => {
  const cached = cache.get('live');
  if (cached)      return res.json({ ok: true, data: cached });
  if (lastPayload) return res.json({ ok: true, data: lastPayload, stale: true });
  if (pollError)   return res.status(503).json({ ok: false, error: pollError });
  res.status(503).json({ ok: false, error: 'First poll not yet complete — wait a few seconds' });
});

// Liveness / health probe
app.get('/api/health', (req, res) => {
  res.json({
    ok:         true,
    uptime:     Math.round(process.uptime()),
    lastPoll:   lastPayload?.ts || null,
    pollErrors: lastPayload?.errors || [],
    akamaiAuth: credCheckResult,
    pollError,
  });
});

// Force immediate re-poll
app.post('/api/poll', async (req, res) => {
  if (process.env.POLL_SECRET && req.headers['x-poll-secret'] !== process.env.POLL_SECRET)
    return res.status(403).json({ ok: false, error: 'Forbidden' });
  await poll();
  res.json({ ok: true, data: cache.get('live') });
});

// ── DISCOVERY ENDPOINTS (help you find GTM domain/property names) ──────

// List all GTM domains in your Akamai account
// GET http://localhost:4000/api/discover/gtm-domains
app.get('/api/discover/gtm-domains', async (req, res) => {
  const result = await akamai.discoverGTMDomains();
  res.json(result);
});

// List all properties in a GTM domain
// GET http://localhost:4000/api/discover/gtm-properties?domain=indigo.akadns.net
app.get('/api/discover/gtm-properties', async (req, res) => {
  const domain = req.query.domain;
  if (!domain) return res.status(400).json({ error: 'Pass ?domain=your.domain.akadns.net' });
  const result = await akamai.discoverProperties(domain);
  res.json(result);
});

// List CP codes
// GET http://localhost:4000/api/discover/cp-codes
app.get('/api/discover/cp-codes', async (req, res) => {
  const result = await akamai.discoverCPCodes();
  res.json(result);
});

// Re-verify creds on demand
// GET http://localhost:4000/api/verify-akamai
app.get('/api/verify-akamai', async (req, res) => {
  const result = await akamai.verifyCredentials();
  res.json(result);
});

app.listen(PORT, () => {
  console.log(`Proxy listening on http://localhost:${PORT}`);
  console.log(`Poll every ${POLL / 1000}s`);
  console.log('');
  console.log('Useful endpoints:');
  console.log(`  http://localhost:${PORT}/api/live                  — live dashboard data`);
  console.log(`  http://localhost:${PORT}/api/health                — server health`);
  console.log(`  http://localhost:${PORT}/api/verify-akamai         — test Akamai creds`);
  console.log(`  http://localhost:${PORT}/api/discover/gtm-domains  — list your GTM domains`);
  console.log(`  http://localhost:${PORT}/api/discover/gtm-properties?domain=YOUR_DOMAIN`);
  console.log(`  http://localhost:${PORT}/api/discover/cp-codes     — list your CP codes`);
  console.log('');
});
