'use strict';
const akamai     = require('./clients/akamai');
const azure      = require('./clients/azure');
const threescale = require('./clients/threescale');
const ocp        = require('./clients/ocp');
const navitaire  = require('./clients/navitaire');

function hc(s) {
  if (s === 'healthy')  return 'ok';
  if (s === 'degraded') return 'warn';
  if (s === 'error')    return 'err';
  return 'unknown';
}

async function aggregate() {
  const errors = [];
  const safe = (label, fn) => fn().catch(e => { errors.push(`${label}: ${e.message}`); return null; });

  const [akSplit, akCluster, akEdge, akOrigin, gwData, scData, ocpData, navData] = await Promise.all([
    safe('akamai:aem_split',     () => akamai.getAEMSplit()),
    safe('akamai:cluster_split', () => akamai.getClusterSplit()),
    safe('akamai:edge_metrics',  () => akamai.getEdgeMetrics()),
    safe('akamai:origin_health', () => akamai.getOriginHealth()),
    safe('azure',                () => azure.getAllGatewayData()),
    safe('3scale',               () => threescale.getAllScaleData()),
    safe('ocp',                  () => ocp.getAllOCPData()),
    safe('navitaire',            () => navitaire.getNavitaireHealth()),
  ]);

  const pct = {
    sky:  akSplit?.sky  ?? 90,
    can:  akSplit?.can  ?? 10,
    int1: akCluster?.int1 ?? 50,
    int2: akCluster?.int2 ?? 49,
    ss:   akCluster?.ss  ?? 1,
  };

  const nodeHealth = {
    aem_sky: hc(akOrigin?.sky  || 'unknown'),
    aem_can: hc(akOrigin?.can  || 'unknown'),
    gw1: hc(gwData?.gw1?.healthy ? 'healthy' : gwData?.gw1 ? 'degraded' : 'unknown'),
    gw2: hc(gwData?.gw2?.healthy ? 'healthy' : gwData?.gw2 ? 'degraded' : 'unknown'),
    gw3: hc(gwData?.gw3?.healthy ? 'healthy' : gwData?.gw3 ? 'degraded' : 'unknown'),
    sc1: hc(scData?.sc1 ? 'healthy' : 'unknown'),
    sc2: hc(scData?.sc2 ? 'healthy' : 'unknown'),
    sc3: hc(scData?.sc3 ? 'healthy' : 'unknown'),
    sky1: hc(ocpData?.sky1?.health || 'unknown'),
    can1: hc(ocpData?.can1?.health || 'unknown'),
    sky2: hc(ocpData?.sky2?.health || 'unknown'),
    can2: hc(ocpData?.can2?.health || 'unknown'),
    sky3: hc(ocpData?.sky3?.health || 'unknown'),
    can3: hc(ocpData?.can3?.health || 'unknown'),
    nav:  hc(navData?.status || 'unknown'),
  };

  // What's configured (for dashboard to show in Akamai info card)
  const akamaiStatus = {
    'Auth':          '✓ Connected',
    'AEM Split':     akSplit   ? `${pct.sky}% prod / ${pct.can}% canary` : '— GTM props not set',
    'Cluster Split': akCluster ? `INT1 ${pct.int1}% · INT2 ${pct.int2}% · SS ${pct.ss}%` : '— GTM props not set',
    'Edge RPS Prod': akEdge?.prod?.rps    != null ? `${akEdge.prod.rps} req/s`    : '— CP code not set',
    'Edge RPS Can':  akEdge?.canary?.rps  != null ? `${akEdge.canary.rps} req/s`  : '— CP code not set',
    'CDN Offload':   akEdge?.prod?.offload != null ? `${akEdge.prod.offload}%`    : '—',
  };

  const nodeStats = {
    akamai:  akamaiStatus,
    aem_sky: { Traffic: `${pct.sky}%`,  Health: akOrigin?.sky || 'unknown' },
    aem_can: { Traffic: `${pct.can}%`,  Health: akOrigin?.can || 'unknown' },
    gw1: gwData?.gw1 ? { Health: gwData.gw1.healthy?'✓ All up':'⚠ Check backends', 'KB/s': Math.round((gwData.gw1.throughput||0)/1000), 'Failed Req': gwData.gw1.failedRequests??0, 'Healthy Hosts': gwData.gw1.healthyHosts??0 } : { Status: 'not configured' },
    gw2: gwData?.gw2 ? { Health: gwData.gw2.healthy?'✓ All up':'⚠ Check backends', 'KB/s': Math.round((gwData.gw2.throughput||0)/1000), 'Failed Req': gwData.gw2.failedRequests??0, 'Healthy Hosts': gwData.gw2.healthyHosts??0 } : { Status: 'not configured' },
    gw3: gwData?.gw3 ? { Health: gwData.gw3.healthy?'✓ All up':'⚠ Check backends', 'KB/s': Math.round((gwData.gw3.throughput||0)/1000), 'Failed Req': gwData.gw3.failedRequests??0, 'Healthy Hosts': gwData.gw3.healthyHosts??0 } : { Status: 'not configured' },
    sc1: scData?.sc1 ? { 'Hits/hr': scData.sc1.hits, RPS: scData.sc1.rps, Endpoint: scData.sc1.endpoint||'—' } : { Status: 'not configured' },
    sc2: scData?.sc2 ? { 'Hits/hr': scData.sc2.hits, RPS: scData.sc2.rps, Endpoint: scData.sc2.endpoint||'—' } : { Status: 'not configured' },
    sc3: scData?.sc3 ? { 'Hits/hr': scData.sc3.hits, RPS: scData.sc3.rps, Endpoint: scData.sc3.endpoint||'—' } : { Status: 'not configured' },
    sky1: ocpData?.sky1 ? { Pods: `${ocpData.sky1.pods?.running??0}/${ocpData.sky1.pods?.total??0}`, Deploys: ocpData.sky1.deployments?.allReady?'✓ Ready':'⚠ Partial', Health: ocpData.sky1.health } : { Status: 'not configured' },
    can1: ocpData?.can1 ? { Pods: `${ocpData.can1.pods?.running??0}/${ocpData.can1.pods?.total??0}`, Deploys: ocpData.can1.deployments?.allReady?'✓ Ready':'⚠ Partial', Health: ocpData.can1.health } : { Status: 'not configured' },
    sky2: ocpData?.sky2 ? { Pods: `${ocpData.sky2.pods?.running??0}/${ocpData.sky2.pods?.total??0}`, Deploys: ocpData.sky2.deployments?.allReady?'✓ Ready':'⚠ Partial', Health: ocpData.sky2.health } : { Status: 'not configured' },
    can2: ocpData?.can2 ? { Pods: `${ocpData.can2.pods?.running??0}/${ocpData.can2.pods?.total??0}`, Deploys: ocpData.can2.deployments?.allReady?'✓ Ready':'⚠ Partial', Health: ocpData.can2.health } : { Status: 'not configured' },
    sky3: ocpData?.sky3 ? { Pods: `${ocpData.sky3.pods?.running??0}/${ocpData.sky3.pods?.total??0}`, Health: ocpData.sky3.health } : { Status: 'not configured' },
    can3: ocpData?.can3 ? { Pods: `${ocpData.can3.pods?.running??0}/${ocpData.can3.pods?.total??0}`, Health: ocpData.can3.health } : { Status: 'not configured' },
    nav:  navData        ? { Status: navData.status, Latency: navData.latencyMs!=null?`${navData.latencyMs}ms`:'—', Consumers: 'All 6 NS' } : { Status: 'not configured' },
  };

  return { ts: new Date().toISOString(), pct, nodeHealth, nodeStats, errors };
}

module.exports = { aggregate };
