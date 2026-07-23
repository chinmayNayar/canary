'use strict';
/**
 * Akamai Client — IndiGo Canary Live Dashboard
 *
 * Live credentials already set in .env.
 * GTM property: apprd
 * CP Code: 1984356 (GW-SS-ARO.goindigo.in)
 *
 * On first run, if AKAMAI_GTM_DOMAIN=AUTODISCOVER, the server will
 * call discoverGTMDomains() and print the domain to the terminal.
 * Paste that domain into .env and restart — GTM data will then flow.
 */

const EdgeGrid = require('edgegrid');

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

function signedGet(path) {
  return new Promise((resolve, reject) => {
    const g = eg();
    g.auth({ path, method: 'GET', headers: {} });
    g.send((err, resp, body) => {
      if (err) return reject(new Error(`EdgeGrid: ${err.message || err}`));
      const status = resp?.statusCode;
      let parsed;
      try { parsed = JSON.parse(body); } catch (_) { parsed = body; }
      if (status >= 400) {
        const msg = (parsed?.detail || parsed?.title || String(body)).slice(0, 300);
        return reject(new Error(`HTTP ${status}: ${msg}`));
      }
      resolve({ status, data: parsed });
    });
  });
}

// true only when a value is real (not PENDING / AUTODISCOVER / empty)
function ready(key) {
  const v = process.env[key];
  return v && v !== 'PENDING' && v !== 'AUTODISCOVER' && v.trim() !== '';
}

function gtmDomain() {
  return process.env.AKAMAI_GTM_DOMAIN;
}

// ─── VERIFY CREDS ────────────────────────────────────────────────────
async function verifyCredentials() {
  try {
    const { status, data } = await signedGet('/identity-management/v3/user-profile');
    return {
      ok: true, status,
      username: data?.firstName ? `${data.firstName} ${data.lastName}` : (data?.uiIdentityId || 'connected'),
      email: data?.email || '—',
    };
  } catch (err) {
    if (err.message.includes('HTTP 403'))
      return { ok: true, status: 403, note: 'Auth valid (403 expected if identity scope not granted)' };
    return { ok: false, error: err.message };
  }
}

// ─── DISCOVER GTM DOMAINS ────────────────────────────────────────────
async function discoverGTMDomains() {
  try {
    const { data } = await signedGet('/config-gtm/v1/domains');
    const items = data.items || data || [];
    return items.map(d => ({ name: d.name, type: d.type, status: d.status }));
  } catch (err) {
    return { error: err.message };
  }
}

// ─── DISCOVER PROPERTIES ─────────────────────────────────────────────
async function discoverProperties(domain) {
  try {
    const { data } = await signedGet(`/config-gtm/v1/domains/${domain}/properties`);
    const items = data.items || data || [];
    return items.map(p => ({
      name: p.name, type: p.type,
      trafficTargets: (p.trafficTargets || []).map(t => ({
        name: t.name, weight: t.weight, enabled: t.enabled,
      })),
    }));
  } catch (err) { return { error: err.message }; }
}

// ─── DISCOVER CP CODES ───────────────────────────────────────────────
async function discoverCPCodes() {
  try {
    const { data } = await signedGet('/cprg/v1/cpcodes?contractId=&groupId=');
    return (data.items || []).map(c => ({ cpCodeId: c.cpCodeId, name: c.name }));
  } catch (err) { return { error: err.message }; }
}

// ─── GTM PROPERTY WEIGHTS ────────────────────────────────────────────
async function getGTMWeights(propName) {
  const { data } = await signedGet(`/config-gtm/v1/domains/${gtmDomain()}/properties/${propName}`);
  const targets = data.trafficTargets || [];
  const total   = targets.reduce((s, t) => s + (t.weight || 0), 0) || 1;
  const weights = {};
  targets.forEach(t => {
    const key = (t.name || `dc_${t.datacenterId}`).toLowerCase().replace(/[\s\-\.]/g, '_');
    weights[key] = Math.round((t.weight / total) * 100);
  });
  console.log(`[Akamai] GTM "${propName}" weights:`, weights);
  return { weights, targets };
}

// ─── AEM SPLIT ───────────────────────────────────────────────────────
async function getAEMSplit() {
  if (!ready('AKAMAI_GTM_DOMAIN')) {
    console.log('[Akamai] AEM split: GTM domain not set — check terminal for discovered domain');
    return null;
  }
  try {
    const { weights } = await getGTMWeights(process.env.AKAMAI_GTM_PROP_AEM);
    let sky = 0, can = 0, others = [];
    for (const [k, v] of Object.entries(weights)) {
      if (k.includes('prod') || k.includes('sky') || k.includes('blue') || k.includes('primary')) sky += v;
      else if (k.includes('can') || k.includes('green') || k.includes('release')) can += v;
      else others.push(v);
    }
    if (sky === 0 && can === 0) {
      sky = others[0] || 90;
      can = others.slice(1).reduce((s, v) => s + v, 0) || 10;
    }
    const tot = sky + can || 100;
    return { sky: Math.round(sky / tot * 100), can: 100 - Math.round(sky / tot * 100) };
  } catch (err) {
    console.error('[Akamai] AEM split:', err.message);
    return null;
  }
}

// ─── CLUSTER SPLIT ───────────────────────────────────────────────────
async function getClusterSplit() {
  if (!ready('AKAMAI_GTM_DOMAIN')) return null;
  try {
    const { weights } = await getGTMWeights(process.env.AKAMAI_GTM_PROP_SKY);
    let int1 = 0, int2 = 0, ss = 0, others = [];
    for (const [k, v] of Object.entries(weights)) {
      if (k.includes('int1') || k.includes('int_1')) int1 += v;
      else if (k.includes('int2') || k.includes('int_2')) int2 += v;
      else if (k.includes('ss') || k.includes('dr') || k.includes('standby')) ss += v;
      else others.push([k, v]);
    }
    if (int1 === 0 && int2 === 0 && ss === 0) {
      int1 = others[0]?.[1] || 50;
      int2 = others[1]?.[1] || 49;
      ss   = others[2]?.[1] || 1;
    }
    const tot = int1 + int2 + ss || 100;
    const r1 = Math.round(int1 / tot * 100);
    const r2 = Math.round(int2 / tot * 100);
    return { int1: r1, int2: r2, ss: Math.max(0, 100 - r1 - r2) };
  } catch (err) {
    console.error('[Akamai] Cluster split:', err.message);
    return null;
  }
}

// ─── EDGE METRICS ────────────────────────────────────────────────────
async function getEdgeMetrics() {
  if (!ready('AKAMAI_CP_CODE_PROD')) return null;
  try {
    const now   = new Date();
    const start = new Date(now - 5 * 60 * 1000).toISOString();
    const end   = now.toISOString();
    async function cpMetrics(cpCode, label) {
      const path = `/reporting-api/v1/reports/bytes-by-cpcode/versions/1/report-executor`
                 + `?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`
                 + `&objectIds=${cpCode}&metrics=hitsOffload,edgeHits`;
      const { data } = await signedGet(path);
      const row  = (data.data || [])[0] || {};
      const hits = parseFloat(row.edgeHits || 0);
      return { rps: +(hits / 300).toFixed(1), offload: parseFloat(row.hitsOffload || 0), label };
    }
    const [prod, canary] = await Promise.all([
      cpMetrics(process.env.AKAMAI_CP_CODE_PROD,   'prod'),
      cpMetrics(process.env.AKAMAI_CP_CODE_CANARY, 'canary'),
    ]);
    return { prod, canary };
  } catch (err) {
    console.error('[Akamai] Edge metrics:', err.message);
    return null;
  }
}

// ─── ORIGIN HEALTH ───────────────────────────────────────────────────
async function getOriginHealth() {
  if (!ready('AKAMAI_GTM_DOMAIN')) return null;
  try {
    const domain = gtmDomain();
    async function propHealth(propName) {
      const { data } = await signedGet(`/config-gtm/v1/domains/${domain}/properties/${propName}/status`);
      const dcs = data.datacenters || [];
      const allUp = dcs.every(d => !d.cutOff && !d.disabled);
      const anyUp = dcs.some(d  => !d.cutOff && !d.disabled);
      return allUp ? 'healthy' : anyUp ? 'degraded' : 'error';
    }
    const [sky, can] = await Promise.all([
      propHealth(process.env.AKAMAI_GTM_PROP_AEM),
      propHealth(process.env.AKAMAI_GTM_PROP_CAN),
    ]);
    return { sky, can };
  } catch (err) {
    console.error('[Akamai] Origin health:', err.message);
    return null;
  }
}

module.exports = {
  verifyCredentials, discoverGTMDomains, discoverProperties, discoverCPCodes,
  getAEMSplit, getClusterSplit, getEdgeMetrics, getOriginHealth,
};
