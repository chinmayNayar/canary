'use strict';
/**
 * Azure client — App Gateway preferred; falls back to Azure Load Balancer
 * when the configured subscription/RG has no Application Gateways
 * (common for ARO/OCP non-prod clusters).
 */
const axios = require('axios');

function filled(key) {
  const v = process.env[key];
  if (!v || !String(v).trim()) return false;
  const s = String(v).trim();
  return !s.startsWith('FILL_') && s !== 'PENDING' && s !== 'AUTODISCOVER';
}

let _token = null, _tokenExpiry = 0;
let _discovered = null;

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

function authHeaders(token) {
  return { Authorization: `Bearer ${token}` };
}

function rgBase() {
  return `https://management.azure.com/subscriptions/${process.env.AZURE_SUBSCRIPTION_ID}`
       + `/resourceGroups/${process.env.AZURE_RESOURCE_GROUP}`;
}

async function verifyCredentials() {
  if (!filled('AZURE_TENANT_ID') || !filled('AZURE_CLIENT_ID') || !filled('AZURE_CLIENT_SECRET')) {
    return { ok: false, error: 'AZURE_TENANT_ID / CLIENT_ID / CLIENT_SECRET not set' };
  }
  try {
    await getToken();
    return {
      ok: true,
      tenant: process.env.AZURE_TENANT_ID,
      subscription: process.env.AZURE_SUBSCRIPTION_ID,
      resourceGroup: process.env.AZURE_RESOURCE_GROUP,
      region: process.env.AZURE_REGION || null,
      prefix: process.env.AZURE_RESOURCE_PREFIX || null,
    };
  } catch (err) {
    const detail = err.response?.data?.error_description || err.response?.data?.error || err.message;
    return { ok: false, error: String(detail) };
  }
}

async function listApplicationGateways() {
  const token = await getToken();
  const headers = authHeaders(token);
  const api = 'api-version=2023-05-01';

  try {
    const { data } = await axios.get(`${rgBase()}/providers/Microsoft.Network/applicationGateways?${api}`, {
      headers, timeout: 20_000,
    });
    const items = (data.value || []).map(g => ({
      name: g.name,
      location: g.location,
      type: 'applicationGateway',
      provisioningState: g.properties?.provisioningState,
      operationalState: g.properties?.operationalState,
      id: g.id,
    }));
    if (items.length) return { ok: true, scope: 'resourceGroup', kind: 'applicationGateway', gateways: items };
  } catch (err) {
    console.warn('[Azure] RG App GW list:', err.response?.data?.error?.message || err.message);
  }

  const subUrl = `https://management.azure.com/subscriptions/${process.env.AZURE_SUBSCRIPTION_ID}`
               + `/providers/Microsoft.Network/applicationGateways?${api}`;
  const { data } = await axios.get(subUrl, { headers, timeout: 30_000 });
  const items = (data.value || []).map(g => ({
    name: g.name,
    location: g.location,
    type: 'applicationGateway',
    resourceGroup: (g.id || '').match(/resourceGroups\/([^/]+)/i)?.[1] || null,
    provisioningState: g.properties?.provisioningState,
    operationalState: g.properties?.operationalState,
    id: g.id,
  }));
  return { ok: true, scope: 'subscription', kind: 'applicationGateway', gateways: items };
}

async function listLoadBalancers() {
  const token = await getToken();
  const headers = authHeaders(token);
  const api = 'api-version=2023-05-01';
  const prefix = (process.env.AZURE_RESOURCE_PREFIX || '').toLowerCase();

  let items = [];
  try {
    const { data } = await axios.get(`${rgBase()}/providers/Microsoft.Network/loadBalancers?${api}`, {
      headers, timeout: 20_000,
    });
    items = data.value || [];
  } catch (err) {
    const { data } = await axios.get(
      `https://management.azure.com/subscriptions/${process.env.AZURE_SUBSCRIPTION_ID}/providers/Microsoft.Network/loadBalancers?${api}`,
      { headers, timeout: 30_000 }
    );
    items = data.value || [];
  }

  const mapped = items.map(lb => {
    const pools = lb.properties?.backendAddressPools || [];
    const backendCount = pools.reduce((n, p) => {
      const a = p.properties?.backendIPConfigurations?.length
             || p.properties?.loadBalancerBackendAddresses?.length
             || 0;
      return n + a;
    }, 0);
    return {
      name: lb.name,
      location: lb.location,
      type: 'loadBalancer',
      sku: lb.sku?.name,
      backendCount,
      isInternal: /internal/i.test(lb.name),
      id: lb.id,
      resourceGroup: (lb.id || '').match(/resourceGroups\/([^/]+)/i)?.[1] || process.env.AZURE_RESOURCE_GROUP,
    };
  });

  // Prefer prefix-matched LBs (ARO cluster), public first then internal
  const preferred = prefix
    ? mapped.filter(l => l.name.toLowerCase().includes(prefix))
    : mapped;
  const pool = (preferred.length ? preferred : mapped).sort((a, b) => {
    if (a.isInternal !== b.isInternal) return a.isInternal ? 1 : -1;
    return a.name.localeCompare(b.name);
  });

  return { ok: true, scope: 'resourceGroup', kind: 'loadBalancer', gateways: pool };
}

function mapToSlots(resources) {
  const byName = Object.fromEntries(resources.map(g => [g.name.toLowerCase(), g.name]));

  function pick(envKey, patterns) {
    if (filled(envKey)) {
      const want = process.env[envKey];
      if (byName[want.toLowerCase()] || !resources.length) return want;
    }
    const hit = resources.find(g => patterns.some(p => p.test(g.name)));
    return hit ? hit.name : null;
  }

  let gw1 = pick('AZURE_GW_INT1', [/int[_-]?1/i, /primary/i, /(?<!internal)$/i]);
  let gw2 = pick('AZURE_GW_INT2', [/int[_-]?2/i, /secondary/i, /internal/i]);
  let gw3 = pick('AZURE_GW_SS',   [/ss[_-]?dr/i, /\bss\b/i, /dr\b/i, /standby/i]);

  // For LB fallback: public → gw1, internal → gw2, first remaining → gw3
  const used = new Set([gw1, gw2, gw3].filter(Boolean).map(n => n.toLowerCase()));
  const leftover = resources.map(g => g.name).filter(n => !used.has(n.toLowerCase()));

  if (!gw1) {
    const pub = resources.find(g => !g.isInternal) || resources[0];
    gw1 = pub?.name || leftover.shift() || null;
    if (gw1) used.add(gw1.toLowerCase());
  }
  if (!gw2) {
    const inn = resources.find(g => g.isInternal && !used.has(g.name.toLowerCase()));
    gw2 = inn?.name || leftover.find(n => !used.has(n.toLowerCase())) || null;
    if (gw2) used.add(gw2.toLowerCase());
  }
  if (!gw3) {
    gw3 = leftover.find(n => !used.has(n.toLowerCase())) || gw1;
  }

  return { gw1, gw2, gw3, all: resources.map(g => g.name) };
}

async function resolveGatewayNames() {
  if (_discovered) return _discovered;

  try {
    const appGws = await listApplicationGateways();
    if ((appGws.gateways || []).length) {
      const mapped = mapToSlots(appGws.gateways);
      _discovered = { ...mapped, source: 'discovered', kind: 'applicationGateway', scope: appGws.scope };
      console.log('[Azure] App Gateways:', mapped.all.join(', '));
      console.log(`[Azure] Mapped → gw1=${mapped.gw1}  gw2=${mapped.gw2}  gw3=${mapped.gw3}`);
      return _discovered;
    }

    console.warn('[Azure] No Application Gateways in subscription — falling back to Load Balancers');
    const lbs = await listLoadBalancers();
    let resources = lbs.gateways || [];

    // If env names are set, prefer those (must exist in list or force-include)
    if (filled('AZURE_GW_INT1') || filled('AZURE_GW_INT2') || filled('AZURE_GW_SS')) {
      const names = [process.env.AZURE_GW_INT1, process.env.AZURE_GW_INT2, process.env.AZURE_GW_SS]
        .filter(n => n && !String(n).startsWith('FILL_'));
      for (const n of names) {
        if (!resources.find(r => r.name.toLowerCase() === n.toLowerCase())) {
          resources.push({ name: n, type: 'loadBalancer', isInternal: /internal/i.test(n) });
        }
      }
    }

    const mapped = mapToSlots(resources);
    _discovered = {
      ...mapped,
      source: 'discovered-lb',
      kind: 'loadBalancer',
      scope: lbs.scope,
      note: 'No App Gateways found. Using Azure Load Balancers from this RG (ARO/OCP cluster).',
    };
    console.log('[Azure] Load Balancers:', mapped.all.join(', ') || '(none)');
    console.log(`[Azure] Mapped → gw1=${mapped.gw1 || '—'}  gw2=${mapped.gw2 || '—'}  gw3=${mapped.gw3 || '—'}`);
    return _discovered;
  } catch (err) {
    console.error('[Azure] Discovery failed:', err.response?.data?.error?.message || err.message);
    _discovered = {
      gw1: filled('AZURE_GW_INT1') ? process.env.AZURE_GW_INT1 : null,
      gw2: filled('AZURE_GW_INT2') ? process.env.AZURE_GW_INT2 : null,
      gw3: filled('AZURE_GW_SS')   ? process.env.AZURE_GW_SS   : null,
      all: [],
      source: 'fallback',
      kind: 'loadBalancer',
      error: err.message,
    };
    return _discovered;
  }
}

async function getAppGwBackendHealth(gwName) {
  const token = await getToken();
  const resp = await axios.post(
    `${rgBase()}/providers/Microsoft.Network/applicationGateways/${encodeURIComponent(gwName)}/backendhealth?api-version=2023-05-01`,
    {},
    { headers: authHeaders(token), timeout: 20_000, validateStatus: s => s === 200 || s === 202 }
  );
  let healthData = resp.data;
  if (resp.status === 202) {
    const loc = resp.headers['location'];
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 2000));
      const p = await axios.get(loc, {
        headers: authHeaders(token),
        validateStatus: s => [200, 202].includes(s),
      });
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

async function getAppGwMetrics(gwName) {
  const token = await getToken();
  const url = `${rgBase()}/providers/Microsoft.Network/applicationGateways/${encodeURIComponent(gwName)}`
            + `/providers/microsoft.insights/metrics?api-version=2019-07-01`
            + `&metricnames=Throughput,FailedRequests,HealthyHostCount,UnhealthyHostCount`
            + `&aggregation=Average&interval=PT1M`
            + `&timespan=${new Date(Date.now() - 5 * 60_000).toISOString()}/${new Date().toISOString()}`;
  const { data } = await axios.get(url, { headers: authHeaders(token), timeout: 10_000 });
  function latest(name) {
    const m = (data.value || []).find(v => v.name.value === name);
    if (!m) return 0;
    const pts = (m.timeseries || [])[0]?.data || [];
    for (let i = pts.length - 1; i >= 0; i--)
      if (pts[i].average != null) return Math.round(pts[i].average);
    return 0;
  }
  return {
    throughput: latest('Throughput'),
    failedRequests: latest('FailedRequests'),
    healthyHosts: latest('HealthyHostCount'),
    unhealthyHosts: latest('UnhealthyHostCount'),
  };
}

async function getLbSnapshot(lbName) {
  const token = await getToken();
  const headers = authHeaders(token);
  const detailUrl = `${rgBase()}/providers/Microsoft.Network/loadBalancers/${encodeURIComponent(lbName)}?api-version=2023-05-01`;
  const { data: lb } = await axios.get(detailUrl, { headers, timeout: 15_000 });

  const pools = lb.properties?.backendAddressPools || [];
  const backendCount = pools.reduce((n, p) => {
    const a = p.properties?.backendIPConfigurations?.length
           || p.properties?.loadBalancerBackendAddresses?.length
           || 0;
    return n + a;
  }, 0);

  const metricsUrl = `${rgBase()}/providers/Microsoft.Network/loadBalancers/${encodeURIComponent(lbName)}`
    + `/providers/microsoft.insights/metrics?api-version=2019-07-01`
    + `&metricnames=ByteCount,PacketCount,VipAvailability,DipAvailability`
    + `&aggregation=Average,Total&interval=PT1M`
    + `&timespan=${encodeURIComponent(new Date(Date.now() - 5 * 60_000).toISOString() + '/' + new Date().toISOString())}`;

  let byteCount = 0, packetCount = 0, vipAvail = null, dipAvail = null;
  try {
    const { data } = await axios.get(metricsUrl, { headers, timeout: 10_000 });
    function latest(name, field) {
      const m = (data.value || []).find(v => v.name.value === name);
      if (!m) return null;
      const pts = (m.timeseries || [])[0]?.data || [];
      for (let i = pts.length - 1; i >= 0; i--) {
        if (pts[i][field] != null) return pts[i][field];
      }
      return null;
    }
    byteCount = Math.round(latest('ByteCount', 'total') || 0);
    packetCount = Math.round(latest('PacketCount', 'total') || 0);
    vipAvail = latest('VipAvailability', 'average');
    dipAvail = latest('DipAvailability', 'average');
  } catch (err) {
    console.warn(`[Azure] LB metrics ${lbName}:`, err.response?.data?.error?.message || err.message);
  }

  const healthy = vipAvail == null ? backendCount > 0 : vipAvail >= 50;
  return {
    healthy,
    backends: [{ name: `${backendCount} backends`, health: healthy ? 'Healthy' : 'Degraded' }],
    throughput: byteCount, // bytes in last interval — UI labels as B/s-ish total
    failedRequests: 0,
    healthyHosts: backendCount,
    unhealthyHosts: 0,
    vipAvailability: vipAvail != null ? Math.round(vipAvail) : null,
    dipAvailability: dipAvail != null ? Math.round(dipAvail) : null,
    packetCount,
    kind: 'loadBalancer',
    sku: lb.sku?.name,
  };
}

async function getAllGatewayData() {
  if (!filled('AZURE_TENANT_ID') || !filled('AZURE_CLIENT_ID')) {
    console.log('[Azure] Creds not configured yet — skipping');
    return null;
  }

  const mapped = await resolveGatewayNames();
  const gws = { gw1: mapped.gw1, gw2: mapped.gw2, gw3: mapped.gw3 };
  const kind = mapped.kind || 'applicationGateway';

  if (!gws.gw1 && !gws.gw2 && !gws.gw3) {
    console.warn('[Azure] No gateway/LB names resolved');
    return {
      _meta: {
        configured: true,
        source: mapped.source,
        kind,
        discovered: mapped.all || [],
        error: mapped.error || 'No Application Gateways or Load Balancers found',
        note: mapped.note || null,
      },
    };
  }

  const results = {
    _meta: {
      configured: true,
      source: mapped.source,
      kind,
      discovered: mapped.all || [],
      mapped: { gw1: gws.gw1, gw2: gws.gw2, gw3: gws.gw3 },
      note: mapped.note || (kind === 'loadBalancer'
        ? 'Live from Azure Load Balancer (no App GW in this subscription)'
        : null),
    },
  };

  const seen = new Map(); // dedupe identical names (gw3 may alias gw1)
  await Promise.all(Object.entries(gws).map(async ([key, name]) => {
    if (!name) { results[key] = null; return; }
    if (seen.has(name)) {
      results[key] = { ...seen.get(name) };
      return;
    }
    try {
      let data;
      if (kind === 'loadBalancer') {
        data = await getLbSnapshot(name);
      } else {
        const [health, metrics] = await Promise.all([
          getAppGwBackendHealth(name),
          getAppGwMetrics(name),
        ]);
        data = { ...health, ...metrics, kind: 'applicationGateway' };
      }
      const payload = { ...data, name };
      seen.set(name, payload);
      results[key] = payload;
    } catch (err) {
      const detail = err.response?.data?.error?.message || err.message;
      console.error(`[Azure] ${name}:`, detail);
      results[key] = { name, error: detail, healthy: false, kind };
    }
  }));

  return results;
}

function resetDiscovery() { _discovered = null; }

module.exports = {
  getAllGatewayData,
  verifyCredentials,
  listApplicationGateways,
  listLoadBalancers,
  resolveGatewayNames,
  resetDiscovery,
};
