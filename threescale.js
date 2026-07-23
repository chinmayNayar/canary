'use strict';
/**
 * 3scale API Gateway Client
 * Uses Admin API with access_token query parameter (no OAuth needed)
 * Docs: https://access.redhat.com/documentation/en-us/red_hat_3scale_api_management/
 *
 * Fetches per service (INT1, INT2, SS):
 *  - Hits in last hour → RPS
 *  - Backend / proxy endpoint confirmation
 *  - Rate limit headroom (optional alerting)
 */

const axios = require('axios');

function adminBase() {
  return `https://${process.env.THREESCALE_ADMIN_HOST}/admin/api`;
}

function statsBase() {
  return `https://${process.env.THREESCALE_ADMIN_HOST}/stats`;
}

const token = () => process.env.THREESCALE_ACCESS_TOKEN;

/**
 * Fetch usage stats for a service over the last hour.
 * Returns { hits: number (total in last hour), rps: number }
 */
async function getServiceUsage(serviceId) {
  const url = `${statsBase()}/services/${serviceId}/usage.json`
            + `?access_token=${token()}&metric_name=hits&period=hour`;

  const { data } = await axios.get(url, { timeout: 10_000 });
  const total = data.total || 0;
  return {
    hits:     total,
    rps:      +(total / 3600).toFixed(2),
    maxValue: data.max_value || 0,
  };
}

/**
 * Fetch proxy config (confirms live routing target).
 * Returns { endpoint: string }
 */
async function getProxyConfig(serviceId) {
  const url = `${adminBase()}/services/${serviceId}/proxy.json?access_token=${token()}`;
  const { data } = await axios.get(url, { timeout: 10_000 });
  return {
    endpoint:       data.proxy?.endpoint || '',
    sandboxEndpoint: data.proxy?.sandbox_endpoint || '',
  };
}

/**
 * Fetch all 3 3scale services in parallel.
 * Returns { sc1: {...}, sc2: {...}, sc3: {...} }
 */
async function getAllScaleData() {
  const svcs = {
    sc1: process.env.THREESCALE_SVC_INT1,
    sc2: process.env.THREESCALE_SVC_INT2,
    sc3: process.env.THREESCALE_SVC_SS,
  };

  const results = {};
  await Promise.all(
    Object.entries(svcs).map(async ([key, svcId]) => {
      try {
        const [usage, proxy] = await Promise.all([
          getServiceUsage(svcId),
          getProxyConfig(svcId),
        ]);
        results[key] = { ...usage, ...proxy, serviceId: svcId };
      } catch (err) {
        console.error(`[3scale] Service ${svcId} error:`, err.message);
        results[key] = null;
      }
    })
  );

  return results;
}

module.exports = { getAllScaleData };
