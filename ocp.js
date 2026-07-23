'use strict';
/**
 * OpenShift / OCP Client
 * Calls Kubernetes API directly with service account bearer tokens.
 * One API server per cluster (INT1, INT2, SS).
 *
 * Fetches per cluster × namespace:
 *  - Pod running/pending/failed counts  → node health colour
 *  - Deployment readiness               → rollout status
 *  - (Optional) metrics-server CPU/mem  → if metrics-server is installed
 */

const https = require('https');
const axios = require('axios');

// OCP clusters use self-signed certs in most IndiGo environments — disable verify
// (replace with proper CA cert in production)
const httpsAgent = new https.Agent({ rejectUnauthorized: false });

function clusterCfg() {
  return {
    int1: { api: process.env.OCP_INT1_API, token: process.env.OCP_INT1_TOKEN },
    int2: { api: process.env.OCP_INT2_API, token: process.env.OCP_INT2_TOKEN },
    ss:   { api: process.env.OCP_SS_API,   token: process.env.OCP_SS_TOKEN },
  };
}

/**
 * GET any k8s resource from a specific cluster.
 */
async function kGet(api, token, path) {
  const { data } = await axios.get(`${api}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    httpsAgent,
    timeout: 10_000,
  });
  return data;
}

/**
 * Count pods by phase in a namespace on a cluster.
 * Returns { running, pending, failed, total }
 */
async function getPodCounts(api, token, namespace) {
  const data = await kGet(api, token, `/api/v1/namespaces/${namespace}/pods`);
  const items = data.items || [];
  const counts = { running: 0, pending: 0, failed: 0, total: items.length };
  items.forEach(p => {
    const phase = p.status?.phase?.toLowerCase() || '';
    if (phase === 'running')      counts.running++;
    else if (phase === 'pending') counts.pending++;
    else if (phase === 'failed')  counts.failed++;
  });
  return counts;
}

/**
 * Get deployment readiness in a namespace.
 * Returns { ready: number, desired: number, allReady: bool }
 */
async function getDeploymentStatus(api, token, namespace) {
  const data = await kGet(api, token, `/apis/apps/v1/namespaces/${namespace}/deployments`);
  const items = data.items || [];
  let ready = 0, desired = 0;
  items.forEach(d => {
    desired += d.spec?.replicas || 0;
    ready   += d.status?.readyReplicas || 0;
  });
  return { ready, desired, allReady: ready >= desired && desired > 0 };
}

/**
 * Derive health status string from pod counts and deployment status.
 * Returns 'healthy' | 'degraded' | 'error' | 'unknown'
 */
function deriveHealth(pods, deployments) {
  if (!pods || pods.total === 0)             return 'unknown';
  if (pods.failed > 0 || !deployments.allReady) return 'degraded';
  if (pods.running === pods.total)           return 'healthy';
  return 'degraded';
}

/**
 * Fetch data for one cluster × two namespaces (prod + canary).
 * Returns { sky: {...}, can: {...} }
 */
async function getClusterData(clusterKey, cfg) {
  const nsProd   = process.env.OCP_NS_PROD;
  const nsCanary = process.env.OCP_NS_CANARY;

  async function nsData(namespace) {
    const [pods, deps] = await Promise.all([
      getPodCounts(cfg.api, cfg.token, namespace),
      getDeploymentStatus(cfg.api, cfg.token, namespace),
    ]);
    return {
      pods,
      deployments: deps,
      health:      deriveHealth(pods, deps),
    };
  }

  try {
    const [sky, can] = await Promise.all([nsData(nsProd), nsData(nsCanary)]);
    return { sky, can };
  } catch (err) {
    console.error(`[OCP] ${clusterKey} error:`, err.message);
    return { sky: null, can: null };
  }
}

/**
 * Fetch all 3 clusters in parallel.
 * Returns:
 * {
 *   sky1: { health, pods, deployments },  // INT1 prod
 *   can1: { health, pods, deployments },  // INT1 canary
 *   sky2: ..., can2: ...,
 *   sky3: ..., can3: ...,
 * }
 */
async function getAllOCPData() {
  const clusters = clusterCfg();

  const [int1, int2, ss] = await Promise.all([
    getClusterData('int1', clusters.int1),
    getClusterData('int2', clusters.int2),
    getClusterData('ss',   clusters.ss),
  ]);

  return {
    sky1: int1.sky, can1: int1.can,
    sky2: int2.sky, can2: int2.can,
    sky3: ss.sky,   can3: ss.can,
  };
}

module.exports = { getAllOCPData };
