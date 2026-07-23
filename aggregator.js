'use strict';
/**
 * Aggregator
 * Polls all 5 sources in parallel and merges into a single payload
 * that the dashboard /api/live endpoint returns.
 *
 * Shape of final payload:
 * {
 *   ts: ISO timestamp,
 *   pct: { sky, can, int1, int2, ss },          // slider values
 *   nodeHealth: {                                // per node: 'healthy'|'degraded'|'error'|'unknown'
 *     aem_sky, aem_can,
 *     gw1, gw2, gw3,
 *     sc1, sc2, sc3,
 *     sky1, sky2, sky3,
 *     can1, can2, can3,
 *     nav
 *   },
 *   nodeStats: {                                 // rich stats shown in info card
 *     gw1: { rps, failedReq, healthyHosts },
 *     sc1: { rps, hits },
 *     ...
 *   },
 *   errors: []                                   // any source that failed
 * }
 */

const akamai     = require('./clients/akamai');
const azure      = require('./clients/azure');
const threescale = require('./clients/threescale');
const ocp        = require('./clients/ocp');
const navitaire  = require('./clients/navitaire');

function healthColour(status) {
  // Maps health string → colour key used by the dashboard
  if (status === 'healthy')  return 'ok';
  if (status === 'degraded') return 'warn';
  if (status === 'error')    return 'err';
  return 'unknown';
}

async function aggregate() {
  const errors = [];

  // Fire all sources in parallel — failures are caught individually
  const [akSplit, akCluster, akEdge, akOrigin, gwData, scData, ocpData, navData] =
    await Promise.all([
      akamai.getAEMSplit().catch(e => { errors.push(`akamai:aem_split:${e.message}`); return null; }),
      akamai.getClusterSplit().catch(e => { errors.push(`akamai:cluster_split:${e.message}`); return null; }),
      akamai.getEdgeMetrics().catch(e => { errors.push(`akamai:edge_metrics:${e.message}`); return null; }),
      akamai.getOriginHealth().catch(e => { errors.push(`akamai:origin_health:${e.message}`); return null; }),
      azure.getAllGatewayData().catch(e => { errors.push(`azure:gw:${e.message}`); return null; }),
      threescale.getAllScaleData().catch(e => { errors.push(`3scale:${e.message}`); return null; }),
      ocp.getAllOCPData().catch(e => { errors.push(`ocp:${e.message}`); return null; }),
      navitaire.getNavitaireHealth().catch(e => { errors.push(`navitaire:${e.message}`); return null; }),
    ]);

  // ── TRAFFIC PERCENTAGES ──────────────────────────────────────────────
  const pct = {
    sky:  akSplit?.sky  ?? 90,
    can:  akSplit?.can  ?? 10,
    int1: akCluster?.int1 ?? 50,
    int2: akCluster?.int2 ?? 49,
    ss:   akCluster?.ss  ?? 1,
  };

  // ── NODE HEALTH ──────────────────────────────────────────────────────
  const nodeHealth = {
    // AEM nodes — from Akamai origin health
    aem_sky: healthColour(akOrigin?.sky || 'unknown'),
    aem_can: healthColour(akOrigin?.can || 'unknown'),

    // App Gateways — from Azure backend health
    gw1: healthColour(gwData?.gw1?.healthy ? 'healthy' : gwData?.gw1 ? 'degraded' : 'unknown'),
    gw2: healthColour(gwData?.gw2?.healthy ? 'healthy' : gwData?.gw2 ? 'degraded' : 'unknown'),
    gw3: healthColour(gwData?.gw3?.healthy ? 'healthy' : gwData?.gw3 ? 'degraded' : 'unknown'),

    // 3scale — healthy if we got RPS data (API is reachable)
    sc1: healthColour(scData?.sc1 ? 'healthy' : 'unknown'),
    sc2: healthColour(scData?.sc2 ? 'healthy' : 'unknown'),
    sc3: healthColour(scData?.sc3 ? 'healthy' : 'unknown'),

    // OCP namespaces — from pod + deployment health
    sky1: healthColour(ocpData?.sky1?.health || 'unknown'),
    can1: healthColour(ocpData?.can1?.health || 'unknown'),
    sky2: healthColour(ocpData?.sky2?.health || 'unknown'),
    can2: healthColour(ocpData?.can2?.health || 'unknown'),
    sky3: healthColour(ocpData?.sky3?.health || 'unknown'),
    can3: healthColour(ocpData?.can3?.health || 'unknown'),

    // Navitaire
    nav: healthColour(navData?.status || 'unknown'),
  };

  // ── NODE STATS (shown in info card) ─────────────────────────────────
  const nodeStats = {
    akamai: {
      'Edge RPS (prod)':   akEdge?.prod?.rps    ?? '—',
      'Edge RPS (canary)': akEdge?.canary?.rps  ?? '—',
      'AEM Split':         `${pct.sky}% / ${pct.can}%`,
      'Cluster Split':     `INT1 ${pct.int1}% · INT2 ${pct.int2}% · SS ${pct.ss}%`,
      'Prod Offload':      akEdge?.prod?.offload ? `${akEdge.prod.offload}%` : '—',
    },
    aem_sky: {
      'Traffic':  `${pct.sky}%`,
      'Health':   akOrigin?.sky || '—',
    },
    aem_can: {
      'Traffic':  `${pct.can}%`,
      'Health':   akOrigin?.can || '—',
    },
    gw1: {
      'Health':          gwData?.gw1?.healthy ? '✓ All backends up' : '⚠ Check backends',
      'Throughput':      gwData?.gw1?.throughput ? `${Math.round(gwData.gw1.throughput / 1000)} KB/s` : '—',
      'Failed Requests': gwData?.gw1?.failedRequests ?? '—',
      'Healthy Hosts':   gwData?.gw1?.healthyHosts ?? '—',
    },
    gw2: {
      'Health':          gwData?.gw2?.healthy ? '✓ All backends up' : '⚠ Check backends',
      'Throughput':      gwData?.gw2?.throughput ? `${Math.round(gwData.gw2.throughput / 1000)} KB/s` : '—',
      'Failed Requests': gwData?.gw2?.failedRequests ?? '—',
      'Healthy Hosts':   gwData?.gw2?.healthyHosts ?? '—',
    },
    gw3: {
      'Health':          gwData?.gw3?.healthy ? '✓ All backends up' : '⚠ Check backends',
      'Throughput':      gwData?.gw3?.throughput ? `${Math.round(gwData.gw3.throughput / 1000)} KB/s` : '—',
      'Failed Requests': gwData?.gw3?.failedRequests ?? '—',
      'Healthy Hosts':   gwData?.gw3?.healthyHosts ?? '—',
    },
    sc1: {
      'Hits/hr':  scData?.sc1?.hits ?? '—',
      'RPS':      scData?.sc1?.rps  ?? '—',
      'Endpoint': scData?.sc1?.endpoint || '—',
    },
    sc2: {
      'Hits/hr':  scData?.sc2?.hits ?? '—',
      'RPS':      scData?.sc2?.rps  ?? '—',
      'Endpoint': scData?.sc2?.endpoint || '—',
    },
    sc3: {
      'Hits/hr':  scData?.sc3?.hits ?? '—',
      'RPS':      scData?.sc3?.rps  ?? '—',
      'Endpoint': scData?.sc3?.endpoint || '—',
    },
    sky1: {
      'Pods Running': `${ocpData?.sky1?.pods?.running ?? '—'} / ${ocpData?.sky1?.pods?.total ?? '—'}`,
      'Deployments':  ocpData?.sky1?.deployments?.allReady ? '✓ All ready' : '⚠ Partial',
      'Health':       ocpData?.sky1?.health || '—',
    },
    can1: {
      'Pods Running': `${ocpData?.can1?.pods?.running ?? '—'} / ${ocpData?.can1?.pods?.total ?? '—'}`,
      'Deployments':  ocpData?.can1?.deployments?.allReady ? '✓ All ready' : '⚠ Partial',
      'Health':       ocpData?.can1?.health || '—',
    },
    sky2: {
      'Pods Running': `${ocpData?.sky2?.pods?.running ?? '—'} / ${ocpData?.sky2?.pods?.total ?? '—'}`,
      'Deployments':  ocpData?.sky2?.deployments?.allReady ? '✓ All ready' : '⚠ Partial',
      'Health':       ocpData?.sky2?.health || '—',
    },
    can2: {
      'Pods Running': `${ocpData?.can2?.pods?.running ?? '—'} / ${ocpData?.can2?.pods?.total ?? '—'}`,
      'Deployments':  ocpData?.can2?.deployments?.allReady ? '✓ All ready' : '⚠ Partial',
      'Health':       ocpData?.can2?.health || '—',
    },
    sky3: {
      'Pods Running': `${ocpData?.sky3?.pods?.running ?? '—'} / ${ocpData?.sky3?.pods?.total ?? '—'}`,
      'Health':       ocpData?.sky3?.health || '—',
    },
    can3: {
      'Pods Running': `${ocpData?.can3?.pods?.running ?? '—'} / ${ocpData?.can3?.pods?.total ?? '—'}`,
      'Health':       ocpData?.can3?.health || '—',
    },
    nav: {
      'Status':    navData?.status || '—',
      'Latency':   navData?.latencyMs != null ? `${navData.latencyMs} ms` : '—',
      'Consumers': 'All 6 NS',
    },
  };

  return { ts: new Date().toISOString(), pct, nodeHealth, nodeStats, errors };
}

module.exports = { aggregate };
