'use strict';
const https = require('https');
const axios = require('axios');
const httpsAgent = new https.Agent({ rejectUnauthorized: false });

function filled(key) { const v = process.env[key]; return v && !v.startsWith('FILL_'); }

async function kGet(api, token, path) {
  const { data } = await axios.get(`${api}${path}`, {
    headers: { Authorization: `Bearer ${token}` }, httpsAgent, timeout: 10_000,
  });
  return data;
}

async function getPodCounts(api, token, ns) {
  const data = await kGet(api, token, `/api/v1/namespaces/${ns}/pods`);
  const counts = { running: 0, pending: 0, failed: 0, total: (data.items||[]).length };
  (data.items||[]).forEach(p => {
    const ph = p.status?.phase?.toLowerCase() || '';
    if (ph === 'running') counts.running++;
    else if (ph === 'pending') counts.pending++;
    else if (ph === 'failed')  counts.failed++;
  });
  return counts;
}

async function getDeploymentStatus(api, token, ns) {
  const data = await kGet(api, token, `/apis/apps/v1/namespaces/${ns}/deployments`);
  let ready = 0, desired = 0;
  (data.items||[]).forEach(d => { desired += d.spec?.replicas||0; ready += d.status?.readyReplicas||0; });
  return { ready, desired, allReady: ready >= desired && desired > 0 };
}

function deriveHealth(pods, deps) {
  if (!pods || pods.total === 0)          return 'unknown';
  if (pods.failed > 0 || !deps.allReady)  return 'degraded';
  if (pods.running === pods.total)        return 'healthy';
  return 'degraded';
}

async function getClusterData(key, api, token) {
  const nsProd   = process.env.OCP_NS_PROD;
  const nsCanary = process.env.OCP_NS_CANARY;
  async function nsData(ns) {
    const [pods, deps] = await Promise.all([getPodCounts(api, token, ns), getDeploymentStatus(api, token, ns)]);
    return { pods, deployments: deps, health: deriveHealth(pods, deps) };
  }
  try {
    const [sky, can] = await Promise.all([nsData(nsProd), nsData(nsCanary)]);
    return { sky, can };
  } catch (err) {
    console.error(`[OCP] ${key}:`, err.message);
    return { sky: null, can: null };
  }
}

async function getAllOCPData() {
  if (!filled('OCP_INT1_API') || !filled('OCP_INT1_TOKEN')) {
    console.log('[OCP] Creds not configured yet — skipping');
    return null;
  }
  const [int1, int2, ss] = await Promise.all([
    getClusterData('int1', process.env.OCP_INT1_API, process.env.OCP_INT1_TOKEN),
    getClusterData('int2', process.env.OCP_INT2_API, process.env.OCP_INT2_TOKEN),
    getClusterData('ss',   process.env.OCP_SS_API,   process.env.OCP_SS_TOKEN),
  ]);
  return { sky1: int1.sky, can1: int1.can, sky2: int2.sky, can2: int2.can, sky3: ss.sky, can3: ss.can };
}

module.exports = { getAllOCPData };
