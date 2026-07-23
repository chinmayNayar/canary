'use strict';
const axios = require('axios');

function filled(key) { const v = process.env[key]; return v && !v.startsWith('FILL_'); }

let _token = null, _tokenExpiry = 0;

async function getToken() {
  if (_token && Date.now() < _tokenExpiry - 300_000) return _token;
  const { data } = await axios.post(
    `https://login.microsoftonline.com/${process.env.AZURE_TENANT_ID}/oauth2/v2.0/token`,
    new URLSearchParams({
      client_id:     process.env.AZURE_CLIENT_ID,
      client_secret: process.env.AZURE_CLIENT_SECRET,
      grant_type:    'client_credentials',
      scope:         'https://management.azure.com/.default',
    }).toString(),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 10_000 }
  );
  _token = data.access_token;
  _tokenExpiry = Date.now() + data.expires_in * 1000;
  return _token;
}

function mgmtBase() {
  return `https://management.azure.com/subscriptions/${process.env.AZURE_SUBSCRIPTION_ID}`
       + `/resourceGroups/${process.env.AZURE_RESOURCE_GROUP}`
       + `/providers/Microsoft.Network/applicationGateways`;
}

async function getBackendHealth(gwName) {
  const token = await getToken();
  const resp  = await axios.post(`${mgmtBase()}/${gwName}/backendhealth?api-version=2023-05-01`, {}, {
    headers: { Authorization: `Bearer ${token}` }, timeout: 20_000,
    validateStatus: s => s === 200 || s === 202,
  });
  let healthData = resp.data;
  if (resp.status === 202) {
    const loc = resp.headers['location'];
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 2000));
      const p = await axios.get(loc, { headers: { Authorization: `Bearer ${token}` }, validateStatus: s => [200, 202].includes(s) });
      if (p.status === 200) { healthData = p.data; break; }
    }
  }
  let allHealthy = true;
  const backends = [];
  (healthData.backendAddressPools || []).forEach(pool =>
    (pool.backendHttpSettingsCollection || []).forEach(s =>
      (s.servers || []).forEach(srv => {
        backends.push({ name: srv.address, health: srv.health });
        if (srv.health !== 'Healthy') allHealthy = false;
      })
    )
  );
  return { healthy: allHealthy, backends };
}

async function getGatewayMetrics(gwName) {
  const token = await getToken();
  const sub = process.env.AZURE_SUBSCRIPTION_ID;
  const rg  = process.env.AZURE_RESOURCE_GROUP;
  const url = `https://management.azure.com/subscriptions/${sub}/resourceGroups/${rg}`
            + `/providers/Microsoft.Network/applicationGateways/${gwName}`
            + `/providers/microsoft.insights/metrics?api-version=2019-07-01`
            + `&metricnames=Throughput,FailedRequests,HealthyHostCount,UnhealthyHostCount`
            + `&aggregation=Average&interval=PT1M`
            + `&timespan=${new Date(Date.now()-5*60_000).toISOString()}/${new Date().toISOString()}`;
  const { data } = await axios.get(url, { headers: { Authorization: `Bearer ${token}` }, timeout: 10_000 });
  function latest(name) {
    const m = (data.value||[]).find(v => v.name.value === name);
    if (!m) return 0;
    const pts = (m.timeseries||[])[0]?.data || [];
    for (let i = pts.length - 1; i >= 0; i--)
      if (pts[i].average != null) return Math.round(pts[i].average);
    return 0;
  }
  return { throughput: latest('Throughput'), failedRequests: latest('FailedRequests'), healthyHosts: latest('HealthyHostCount'), unhealthyHosts: latest('UnhealthyHostCount') };
}

async function getAllGatewayData() {
  if (!filled('AZURE_TENANT_ID') || !filled('AZURE_CLIENT_ID')) {
    console.log('[Azure] Creds not configured yet — skipping');
    return null;
  }
  const gws = { gw1: process.env.AZURE_GW_INT1, gw2: process.env.AZURE_GW_INT2, gw3: process.env.AZURE_GW_SS };
  const results = {};
  await Promise.all(Object.entries(gws).map(async ([key, gwName]) => {
    try {
      const [health, metrics] = await Promise.all([getBackendHealth(gwName), getGatewayMetrics(gwName)]);
      results[key] = { ...health, ...metrics, name: gwName };
    } catch (err) {
      console.error(`[Azure] ${gwName}:`, err.message);
      results[key] = null;
    }
  }));
  return results;
}

module.exports = { getAllGatewayData };
