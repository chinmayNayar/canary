'use strict';
const axios = require('axios');
const https = require('https');
const httpsAgent = new https.Agent({ rejectUnauthorized: false });

function filled(key) { const v = process.env[key]; return v && !v.startsWith('FILL_'); }

async function getNavitaireHealth() {
  if (!filled('NAVITAIRE_HEALTH_URL')) {
    console.log('[Navitaire] URL not configured yet — skipping');
    return null;
  }
  try {
    const start = Date.now();
    const { data, status } = await axios.get(process.env.NAVITAIRE_HEALTH_URL, {
      headers: { 'X-API-Key': process.env.NAVITAIRE_API_KEY, Accept: 'application/json' },
      httpsAgent, timeout: 8_000, validateStatus: s => s < 600,
    });
    const latencyMs = Date.now() - start;
    const up = status < 300 && (data?.status === 'UP' || data?.status === 'healthy' || data?.healthy === true);
    return { status: up ? 'healthy' : status < 500 ? 'degraded' : 'error', latencyMs, httpStatus: status };
  } catch (err) {
    console.error('[Navitaire]', err.message);
    return { status: 'error', latencyMs: null };
  }
}

module.exports = { getNavitaireHealth };
