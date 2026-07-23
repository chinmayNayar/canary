'use strict';
/**
 * Akamai Client
 * Uses EdgeGrid authentication (HMAC-SHA256 signed requests)
 * Docs: https://techdocs.akamai.com/developer/docs/authenticate-with-edgegrid
 *
 * Fetches:
 *  1. GTM property weights → live AEM split (sky/can %) and cluster split (int1/int2/ss %)
 *  2. Edge RPS via Reporting API → throughput on each CP code
 *  3. Origin health → drives aem_sky / aem_can node colour
 */

const EdgeGrid = require('edgegrid');
const axios    = require('axios');

// EdgeGrid instance (reads AKAMAI_* env vars automatically if path not set)
let eg;
function getEG() {
  if (!eg) {
    eg = new EdgeGrid(
      process.env.AKAMAI_CLIENT_TOKEN,
      process.env.AKAMAI_CLIENT_SECRET,
      process.env.AKAMAI_ACCESS_TOKEN,
      process.env.AKAMAI_HOST
    );
  }
  return eg;
}

/**
 * Signed GET against any Akamai API path.
 * Returns parsed JSON body.
 */
function signedGet(path) {
  return new Promise((resolve, reject) => {
    const g = getEG();
    g.auth({ path, method: 'GET', headers: {} });
    g.send((err, response, body) => {
      if (err) return reject(err);
      try { resolve(JSON.parse(body)); }
      catch (e) { reject(new Error(`Akamai parse error: ${body}`)); }
    });
  });
}

/**
 * GET GTM property → extract datacenter weights
 * Returns e.g. { sky: 90, can: 10 } for the AEM property,
 * or { int1: 50, int2: 49, ss: 1 } for cluster properties.
 *
 * GTM property structure (abbreviated):
 * {
 *   trafficTargets: [
 *     { datacenterId: 1, weight: 90, enabled: true, name: "skyplus-aem" },
 *     { datacenterId: 2, weight: 10, enabled: true, name: "canary-aem"  },
 *   ]
 * }
 */
async function getGTMWeights(propName) {
  const domain = process.env.AKAMAI_GTM_DOMAIN;
  const path   = `/config-gtm/v1/domains/${domain}/properties/${propName}`;
  const data   = await signedGet(path);

  const targets = data.trafficTargets || [];
  const total   = targets.reduce((s, t) => s + (t.weight || 0), 0) || 1;

  // Return raw weight map keyed by datacenter name (lowercase, spaces→underscore)
  const weights = {};
  targets.forEach(t => {
    if (!t.enabled) return;
    const key = (t.name || `dc_${t.datacenterId}`).toLowerCase().replace(/\s+/g, '_');
    weights[key] = Math.round((t.weight / total) * 100);
  });
  return weights;
}

/**
 * Fetch AEM traffic split from GTM AEM property.
 * Returns { sky: number, can: number }
 */
async function getAEMSplit() {
  try {
    const w = await getGTMWeights(process.env.AKAMAI_GTM_PROP_AEM);
    // Datacenter names in GTM should contain "skyplus" and "canary"
    let sky = 90, can = 10;
    for (const [k, v] of Object.entries(w)) {
      if (k.includes('sky') || k.includes('prod')) sky = v;
      if (k.includes('can'))                        can = v;
    }
    // Normalise to 100
    const tot = sky + can || 100;
    return { sky: Math.round(sky / tot * 100), can: Math.round(can / tot * 100) };
  } catch (err) {
    console.error('[Akamai] AEM split error:', err.message);
    return null;
  }
}

/**
 * Fetch cluster traffic split from GTM SkyPlus LB property.
 * Returns { int1: number, int2: number, ss: number }
 */
async function getClusterSplit() {
  try {
    const w = await getGTMWeights(process.env.AKAMAI_GTM_PROP_SKY);
    let int1 = 50, int2 = 49, ss = 1;
    for (const [k, v] of Object.entries(w)) {
      if (k.includes('int1')) int1 = v;
      else if (k.includes('int2')) int2 = v;
      else if (k.includes('ss') || k.includes('dr')) ss = v;
    }
    const tot = int1 + int2 + ss || 100;
    return {
      int1: Math.round(int1 / tot * 100),
      int2: Math.round(int2 / tot * 100),
      ss:   100 - Math.round(int1 / tot * 100) - Math.round(int2 / tot * 100),
    };
  } catch (err) {
    console.error('[Akamai] Cluster split error:', err.message);
    return null;
  }
}

/**
 * Fetch edge RPS / hit rate from Reporting API (last 5 minutes).
 * Returns { prod: { rps, offload }, canary: { rps, offload } }
 */
async function getEdgeMetrics() {
  try {
    const now   = new Date();
    const start = new Date(now - 5 * 60 * 1000).toISOString();
    const end   = now.toISOString();

    const prodCp   = process.env.AKAMAI_CP_CODE_PROD;
    const canaryCp = process.env.AKAMAI_CP_CODE_CANARY;

    async function cpMetrics(cpCode) {
      const path = `/reporting-api/v1/reports/bytes-by-cpcode/versions/1/report-executor`
                 + `?start=${start}&end=${end}&objectIds=${cpCode}`
                 + `&metrics=hitsOffload,edgeHits`;
      const data = await signedGet(path);
      const row  = (data.data || [])[0] || {};
      const hits = parseFloat(row.edgeHits || 0);
      return {
        rps:     +(hits / 300).toFixed(1), // hits over 5 min → per second
        offload: parseFloat(row.hitsOffload || 0),
      };
    }

    const [prod, canary] = await Promise.all([cpMetrics(prodCp), cpMetrics(canaryCp)]);
    return { prod, canary };
  } catch (err) {
    console.error('[Akamai] Edge metrics error:', err.message);
    return null;
  }
}

/**
 * Fetch origin health for AEM properties from GTM status.
 * Returns { sky: 'healthy'|'degraded'|'error', can: 'healthy'|'degraded'|'error' }
 */
async function getOriginHealth() {
  try {
    const domain = process.env.AKAMAI_GTM_DOMAIN;

    async function propHealth(propEnvKey) {
      const propName = process.env[propEnvKey];
      const path = `/config-gtm/v1/domains/${domain}/properties/${propName}/status`;
      const data = await signedGet(path);
      // status.datacenters[].trafficTargetName, .cutOff, .disabled
      const dcs = data.datacenters || [];
      const allUp = dcs.every(d => !d.cutOff && !d.disabled);
      const anyUp = dcs.some(d => !d.cutOff && !d.disabled);
      return allUp ? 'healthy' : anyUp ? 'degraded' : 'error';
    }

    const [sky, can] = await Promise.all([
      propHealth('AKAMAI_GTM_PROP_AEM'),
      propHealth('AKAMAI_GTM_PROP_CAN'),
    ]);
    return { sky, can };
  } catch (err) {
    console.error('[Akamai] Origin health error:', err.message);
    return null;
  }
}

module.exports = { getAEMSplit, getClusterSplit, getEdgeMetrics, getOriginHealth };
