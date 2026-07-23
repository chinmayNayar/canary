'use strict';
/**
 * Azure App Gateway Client
 * Auth: OAuth2 client_credentials → Management API bearer token
 * Docs: https://learn.microsoft.com/en-us/rest/api/application-gateway/
 *
 * Fetches per gateway (INT1, INT2, SS):
 *  - Backend health (Healthy / Unhealthy / Unknown)
 *  - Metrics: Throughput (RPS), FailedRequests, HealthyHostCount, UnhealthyHostCount
 */

const axios = require('axios');

let _token = null;
let _tokenExpiry = 0;

/**
 * Get / refresh Azure management API bearer token.
 * Token valid for 1h — we re-fetch 5 min before expiry.
 */
async function getToken() {
  if (_token && Date.now() < _tokenExpiry - 300_000) return _token;

  const url = `https://login.microsoftonline.com/${process.env.AZURE_TENANT_ID}/oauth2/v2.0/token`;
  const params = new URLSearchParams({
    client_id:     process.env.AZURE_CLIENT_ID,
    client_secret: process.env.AZURE_CLIENT_SECRET,
    grant_type:    'client_credentials',
    scope:         'https://management.azure.com/.default',
  });

  const { data } = await axios.post(url, params.toString(), {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 10_000,
  });

  _token       = data.access_token;
  _tokenExpiry = Date.now() + data.expires_in * 1000;
  return _token;
}

function mgmtBase() {
  const sub = process.env.AZURE_SUBSCRIPTION_ID;
  const rg  = process.env.AZURE_RESOURCE_GROUP;
  return `https://management.azure.com/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.Network/applicationGateways`;
}

/**
 * POST /backendhealth to get pool health per gateway.
 * Returns { healthy: bool, backends: [{name, health}] }
 */
async function getBackendHealth(gwName) {
  const token = await getToken();
  const url   = `${mgmtBase()}/${gwName}/backendhealth?api-version=2023-05-01`;

  // This is an async operation — Azure returns 202 + Location header first
  const resp = await axios.post(url, {}, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: 20_000,
    validateStatus: s => s === 200 || s === 202,
  });

  // If 202, poll the Location URL until done
  let healthData = resp.data;
  if (resp.status === 202) {
    const location = resp.headers['location'];
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 2000));
      const poll = await axios.get(location, {
        headers: { Authorization: `Bearer ${token}` },
        timeout: 15_000,
        validateStatus: s => [200, 202].includes(s),
      });
      if (poll.status === 200) { healthData = poll.data; break; }
    }
  }

  const pools   = healthData.backendAddressPools || [];
  const backends = [];
  let allHealthy = true;

  pools.forEach(pool => {
    (pool.backendHttpSettingsCollection || []).forEach(setting => {
      (setting.servers || []).forEach(srv => {
        backends.push({ name: srv.address, health: srv.health });
        if (srv.health !== 'Healthy') allHealthy = false;
      });
    });
  });

  return { healthy: allHealthy, backends };
}

/**
 * GET Azure Monitor metrics for a gateway.
 * Returns { throughput: number (bps), failedRequests: number, healthyHosts: number, unhealthyHosts: number }
 */
async function getGatewayMetrics(gwName) {
  const token = await getToken();
  const sub   = process.env.AZURE_SUBSCRIPTION_ID;
  const rg    = process.env.AZURE_RESOURCE_GROUP;

  const resourceId = `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.Network/applicationGateways/${gwName}`;
  const url = `https://management.azure.com${resourceId}/providers/microsoft.insights/metrics`
            + `?api-version=2019-07-01`
            + `&metricnames=Throughput,FailedRequests,HealthyHostCount,UnhealthyHostCount`
            + `&aggregation=Average`
            + `&interval=PT1M`
            + `&timespan=${new Date(Date.now() - 5 * 60_000).toISOString()}/${new Date().toISOString()}`;

  const { data } = await axios.get(url, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: 10_000,
  });

  function latest(metricName) {
    const m = (data.value || []).find(v => v.name.value === metricName);
    if (!m) return 0;
    const pts = (m.timeseries || [])[0]?.data || [];
    // Walk backwards to find last non-null value
    for (let i = pts.length - 1; i >= 0; i--) {
      if (pts[i].average !== null && pts[i].average !== undefined)
        return Math.round(pts[i].average);
    }
    return 0;
  }

  return {
    throughput:     latest('Throughput'),      // bytes/sec
    failedRequests: latest('FailedRequests'),
    healthyHosts:   latest('HealthyHostCount'),
    unhealthyHosts: latest('UnhealthyHostCount'),
  };
}

/**
 * Fetch all 3 gateways in parallel.
 * Returns { gw1: {...}, gw2: {...}, gw3: {...} }
 */
async function getAllGatewayData() {
  const gws = {
    gw1: process.env.AZURE_GW_INT1,
    gw2: process.env.AZURE_GW_INT2,
    gw3: process.env.AZURE_GW_SS,
  };

  const results = {};
  await Promise.all(
    Object.entries(gws).map(async ([key, gwName]) => {
      try {
        const [health, metrics] = await Promise.all([
          getBackendHealth(gwName),
          getGatewayMetrics(gwName),
        ]);
        results[key] = { ...health, ...metrics, name: gwName };
      } catch (err) {
        console.error(`[Azure] ${gwName} error:`, err.message);
        results[key] = null;
      }
    })
  );

  return results;
}

module.exports = { getAllGatewayData };
