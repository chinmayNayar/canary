'use strict';
/**
 * Navitaire PSS Health Client
 * Calls the internal health endpoint (ask PSS team for exact URL + auth).
 * Returns { status: 'healthy'|'degraded'|'error', latencyMs: number }
 */

const axios = require('axios');
const https = require('https');
const httpsAgent = new https.Agent({ rejectUnauthorized: false });

async function getNavitaireHealth() {
  try {
    const start = Date.now();
    const { data, status } = await axios.get(process.env.NAVITAIRE_HEALTH_URL, {
      headers: {
        'X-API-Key': process.env.NAVITAIRE_API_KEY,
        'Accept':    'application/json',
      },
      httpsAgent,
      timeout: 8_000,
      validateStatus: s => s < 600,
    });

    const latencyMs = Date.now() - start;

    // Most PSS health endpoints return { status: "UP" } or { status: "DOWN" }
    // Adjust field names to match whatever Navitaire returns
    const up = status < 300 && (data?.status === 'UP' || data?.status === 'healthy' || data?.healthy === true);

    return {
      status:    up ? 'healthy' : status < 500 ? 'degraded' : 'error',
      latencyMs,
      httpStatus: status,
      raw:       data,
    };
  } catch (err) {
    console.error('[Navitaire] Health check error:', err.message);
    return { status: 'error', latencyMs: null };
  }
}

module.exports = { getNavitaireHealth };
