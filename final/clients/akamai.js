'use strict';
/**
 * Akamai Client — IndiGo Canary Dashboard
 *
 * Creds in use:
 *   host         = akab-4pefi3nzfgdwudap-jrjdfu4fybliu266.luna.akamaiapis.net
 *   client_token = akab-rz4jcldtkezrd3s7-oqakzafqmwlckh5s
 *   access_token = akab-23uncur23qy5ow2c-imljaahdse3rh3tw
 *
 * Functions:
 *   verifyCredentials()   — quick identity check, called on startup
 *   getAEMSplit()         — GTM AEM LB weights → pct.sky / pct.can
 *   getClusterSplit()     — GTM SkyPlus LB weights → pct.int1/int2/ss
 *   getEdgeMetrics()      — Reporting API → RPS per CP code
 *   getOriginHealth()     — GTM property status → node health colour
 *   discoverGTMDomains()  — lists all GTM domains (helps you find domain name)
 *   discoverProperties()  — lists all properties in a GTM domain
 *   discoverCPCodes()     — lists CP codes (helps you find CP code numbers)
 *
 * If GTM_DOMAIN / GTM_PROP_* / CP codes are not yet filled in .env,
 * each function returns null gracefully — the aggregator uses fallback values.
 */

const EdgeGrid = require('edgegrid');

// ── SINGLETON EDGEGRID ────────────────────────────────────────────────
let _eg = null;
function eg() {
  if (!_eg) {
    _eg = new EdgeGrid(
      process.env.AKAMAI_CLIENT_TOKEN,
      process.env.AKAMAI_CLIENT_SECRET,
      process.env.AKAMAI_ACCESS_TOKEN,
      process.env.AKAMAI_HOST
    );
  }
  return _eg;
}

// ── SIGNED REQUEST ────────────────────────────────────────────────────
function signedGet(path) {
  return new Promise((resolve, reject) => {
    const g = eg();
    g.auth({ path, method: 'GET', headers: {} });
    g.send((err, resp, body) => {
      if (err) return reject(new Error(`EdgeGrid send error: ${err.message || err}`));
      const status = resp?.statusCode;
      let parsed;
      try { parsed = JSON.parse(body); } catch (_) { parsed = body; }
      if (status >= 400) {
        const msg = parsed?.detail || parsed?.title || JSON.stringify(parsed).slice(0, 200);
        return reject(new Error(`HTTP ${status}: ${msg}`));
      }
      resolve({ status, data: parsed });
    });
  });
}

// ── HELPER: check env var is filled ──────────────────────────────────
function filled(key) {
  const v = process.env[key];
  return v && !v.startsWith('FILL_');
}

// ─────────────────────────────────────────────────────────────────────
// VERIFY CREDENTIALS (called on startup to confirm auth works)
// ─────────────────────────────────────────────────────────────────────
async function verifyCredentials() {
  try {
    // Identity API — works with any valid API client regardless of scope
    const { status, data } = await signedGet('/identity-management/v3/user-profile');
    return {
      ok:       true,
      status,
      username: data?.firstName ? `${data.firstName} ${data.lastName}` : (data?.uiIdentityId || 'unknown'),
      email:    data?.email || '—',
    };
  } catch (err) {
    // 403 = creds valid but scope not granted — still a pass for auth
    if (err.message.includes('HTTP 403')) {
      return { ok: true, status: 403, note: 'Creds valid — identity API scope not granted (expected)' };
    }
    return { ok: false, error: err.message };
  }
}

// ─────────────────────────────────────────────────────────────────────
// DISCOVER GTM DOMAINS (run once to find your domain name)
// ─────────────────────────────────────────────────────────────────────
async function discoverGTMDomains() {
  try {
    const { data } = await signedGet('/config-gtm/v1/domains');
    return (data.items || data || []).map(d => ({
      name:   d.name,
      type:   d.type,
      status: d.status,
    }));
  } catch (err) {
    return { error: err.message };
  }
}

// ─────────────────────────────────────────────────────────────────────
// DISCOVER GTM PROPERTIES in a domain (run once to find property names)
// ─────────────────────────────────────────────────────────────────────
async function discoverProperties(domain) {
  try {
    const { data } = await signedGet(`/config-gtm/v1/domains/${domain}/properties`);
    return (data.items || data || []).map(p => ({
      name:            p.name,
      type:            p.type,
      trafficTargets:  (p.trafficTargets || []).map(t => ({
        name:    t.name,
        weight:  t.weight,
        enabled: t.enabled,
      })),
    }));
  } catch (err) {
    return { error: err.message };
  }
}

// ─────────────────────────────────────────────────────────────────────
// DISCOVER CP CODES (run once to find your CP codes)
// ─────────────────────────────────────────────────────────────────────
async function discoverCPCodes() {
  try {
    const { data } = await signedGet('/cprg/v1/cpcodes?contractId=&groupId=');
    return (data.items || []).map(c => ({
      cpCodeId:    c.cpCodeId,
      name:        c.name,
      productIds:  c.productIds,
    }));
  } catch (err) {
    return { error: err.message };
  }
}

// ─────────────────────────────────────────────────────────────────────
// GTM PROPERTY WEIGHTS
// ─────────────────────────────────────────────────────────────────────
async function getGTMWeights(propName) {
  const domain = process.env.AKAMAI_GTM_DOMAIN;
  const { data } = await signedGet(`/config-gtm/v1/domains/${domain}/properties/${propName}`);
  const targets = data.trafficTargets || [];
  const total   = targets.reduce((s, t) => s + (t.weight || 0), 0) || 1;
  const weights = {};
  targets.forEach(t => {
    if (!t.enabled) return;
    const key = (t.name || `dc_${t.datacenterId}`).toLowerCase().replace(/\s+/g, '_');
    weights[key] = Math.round((t.weight / total) * 100);
  });
  return weights;
}

// ─────────────────────────────────────────────────────────────────────
// AEM SPLIT
// ─────────────────────────────────────────────────────────────────────
async function getAEMSplit() {
  if (!filled('AKAMAI_GTM_DOMAIN') || !filled('AKAMAI_GTM_PROP_AEM')) {
    console.log('[Akamai] AEM split: GTM domain/prop not configured yet — skipping');
    return null;
  }
  try {
    const w = await getGTMWeights(process.env.AKAMAI_GTM_PROP_AEM);
    let sky = 90, can = 10;
    for (const [k, v] of Object.entries(w)) {
      if (k.includes('sky') || k.includes('prod')) sky = v;
      if (k.includes('can'))                        can = v;
    }
    const tot = sky + can || 100;
    const result = { sky: Math.round(sky / tot * 100), can: Math.round(can / tot * 100) };
    console.log('[Akamai] AEM split:', result);
    return result;
  } catch (err) {
    console.error('[Akamai] AEM split error:', err.message);
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────
// CLUSTER SPLIT
// ─────────────────────────────────────────────────────────────────────
async function getClusterSplit() {
  if (!filled('AKAMAI_GTM_DOMAIN') || !filled('AKAMAI_GTM_PROP_SKY')) {
    console.log('[Akamai] Cluster split: GTM domain/prop not configured yet — skipping');
    return null;
  }
  try {
    const w = await getGTMWeights(process.env.AKAMAI_GTM_PROP_SKY);
    let int1 = 50, int2 = 49, ss = 1;
    for (const [k, v] of Object.entries(w)) {
      if (k.includes('int1'))                        int1 = v;
      else if (k.includes('int2'))                   int2 = v;
      else if (k.includes('ss') || k.includes('dr')) ss   = v;
    }
    const tot = int1 + int2 + ss || 100;
    const result = {
      int1: Math.round(int1 / tot * 100),
      int2: Math.round(int2 / tot * 100),
      ss:   100 - Math.round(int1 / tot * 100) - Math.round(int2 / tot * 100),
    };
    console.log('[Akamai] Cluster split:', result);
    return result;
  } catch (err) {
    console.error('[Akamai] Cluster split error:', err.message);
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────
// EDGE METRICS (Reporting API)
// ─────────────────────────────────────────────────────────────────────
async function getEdgeMetrics() {
  if (!filled('AKAMAI_CP_CODE_PROD') || !filled('AKAMAI_CP_CODE_CANARY')) {
    console.log('[Akamai] Edge metrics: CP codes not configured yet — skipping');
    return null;
  }
  try {
    const now   = new Date();
    const start = new Date(now - 5 * 60 * 1000).toISOString();
    const end   = now.toISOString();

    async function cpMetrics(cpCode) {
      const path = `/reporting-api/v1/reports/bytes-by-cpcode/versions/1/report-executor`
                 + `?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
                 + `&objectIds=${cpCode}&metrics=hitsOffload,edgeHits`;
      const { data } = await signedGet(path);
      const row  = (data.data || [])[0] || {};
      const hits = parseFloat(row.edgeHits || 0);
      return {
        rps:     +(hits / 300).toFixed(1),
        offload: parseFloat(row.hitsOffload || 0),
      };
    }

    const [prod, canary] = await Promise.all([
      cpMetrics(process.env.AKAMAI_CP_CODE_PROD),
      cpMetrics(process.env.AKAMAI_CP_CODE_CANARY),
    ]);
    console.log('[Akamai] Edge metrics:', { prod, canary });
    return { prod, canary };
  } catch (err) {
    console.error('[Akamai] Edge metrics error:', err.message);
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────
// ORIGIN HEALTH
// ─────────────────────────────────────────────────────────────────────
async function getOriginHealth() {
  if (!filled('AKAMAI_GTM_DOMAIN') || !filled('AKAMAI_GTM_PROP_AEM')) {
    console.log('[Akamai] Origin health: GTM domain/prop not configured yet — skipping');
    return null;
  }
  try {
    const domain = process.env.AKAMAI_GTM_DOMAIN;

    async function propHealth(propName) {
      const { data } = await signedGet(`/config-gtm/v1/domains/${domain}/properties/${propName}/status`);
      const dcs    = data.datacenters || [];
      const allUp  = dcs.every(d => !d.cutOff && !d.disabled);
      const anyUp  = dcs.some(d => !d.cutOff && !d.disabled);
      return allUp ? 'healthy' : anyUp ? 'degraded' : 'error';
    }

    const [sky, can] = await Promise.all([
      propHealth(process.env.AKAMAI_GTM_PROP_AEM),
      propHealth(process.env.AKAMAI_GTM_PROP_CAN),
    ]);
    const result = { sky, can };
    console.log('[Akamai] Origin health:', result);
    return result;
  } catch (err) {
    console.error('[Akamai] Origin health error:', err.message);
    return null;
  }
}

module.exports = {
  verifyCredentials,
  discoverGTMDomains,
  discoverProperties,
  discoverCPCodes,
  getAEMSplit,
  getClusterSplit,
  getEdgeMetrics,
  getOriginHealth,
};
