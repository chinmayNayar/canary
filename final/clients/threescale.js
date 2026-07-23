'use strict';
const axios = require('axios');

function filled(key) { const v = process.env[key]; return v && !v.startsWith('FILL_'); }

const adminBase = () => `https://${process.env.THREESCALE_ADMIN_HOST}/admin/api`;
const statsBase = () => `https://${process.env.THREESCALE_ADMIN_HOST}/stats`;
const tok       = () => process.env.THREESCALE_ACCESS_TOKEN;

async function getServiceUsage(serviceId) {
  const { data } = await axios.get(
    `${statsBase()}/services/${serviceId}/usage.json?access_token=${tok()}&metric_name=hits&period=hour`,
    { timeout: 10_000 }
  );
  const total = data.total || 0;
  return { hits: total, rps: +(total / 3600).toFixed(2), maxValue: data.max_value || 0 };
}

async function getProxyConfig(serviceId) {
  const { data } = await axios.get(
    `${adminBase()}/services/${serviceId}/proxy.json?access_token=${tok()}`,
    { timeout: 10_000 }
  );
  return { endpoint: data.proxy?.endpoint || '', sandboxEndpoint: data.proxy?.sandbox_endpoint || '' };
}

async function getAllScaleData() {
  if (!filled('THREESCALE_ADMIN_HOST') || !filled('THREESCALE_ACCESS_TOKEN')) {
    console.log('[3scale] Creds not configured yet — skipping');
    return null;
  }
  const svcs = { sc1: process.env.THREESCALE_SVC_INT1, sc2: process.env.THREESCALE_SVC_INT2, sc3: process.env.THREESCALE_SVC_SS };
  const results = {};
  await Promise.all(Object.entries(svcs).map(async ([key, svcId]) => {
    if (!svcId || svcId.startsWith('FILL_')) { results[key] = null; return; }
    try {
      const [usage, proxy] = await Promise.all([getServiceUsage(svcId), getProxyConfig(svcId)]);
      results[key] = { ...usage, ...proxy, serviceId: svcId };
    } catch (err) {
      console.error(`[3scale] ${svcId}:`, err.message);
      results[key] = null;
    }
  }));
  return results;
}

module.exports = { getAllScaleData };
