'use strict';
const akamai=require('./clients/akamai');
const azure=require('./clients/azure');
const threescale=require('./clients/threescale');
const ocp=require('./clients/ocp');
const navitaire=require('./clients/navitaire');

function hc(s){if(s==='healthy')return'ok';if(s==='degraded')return'warn';if(s==='error')return'err';return'unknown';}
function statusOf(val,errLabel,errors){
  if(val) return 'live';
  if((errors||[]).some(e=>String(e).toLowerCase().includes(String(errLabel).toLowerCase()))) return 'error';
  return 'pending';
}
function gwHealth(gw){
  if(!gw) return 'unknown';
  if(gw.error) return 'err';
  return gw.healthy ? 'healthy' : 'degraded';
}
function gwStat(gw){
  if(!gw) return {Status:'pending Azure creds'};
  if(gw.error) return {Status:'⚠ Error',Detail:String(gw.error).slice(0,80),Name:gw.name||'—'};
  const base={
    Name:gw.name||'—',
    Type:gw.kind==='loadBalancer'?'Azure LB':'App Gateway',
    Health:gw.healthy?'✓ All up':'⚠ Check backends',
  };
  if(gw.kind==='loadBalancer'){
    return {
      ...base,
      Backends:gw.healthyHosts??0,
      'VIP Avail %':gw.vipAvailability??'—',
      'DIP Avail %':gw.dipAvailability??'—',
      'Bytes/min':gw.throughput??0,
      Packets:gw.packetCount??0,
    };
  }
  return {
    ...base,
    'KB/s':Math.round((gw.throughput||0)/1000),
    Failed:gw.failedRequests??0,
    'Healthy Hosts':gw.healthyHosts??0,
  };
}

async function aggregate(){
  const errors=[];
  const safe=(label,fn)=>fn().catch(e=>{errors.push(`${label}: ${e.message}`);return null;});

  const[akSplit,akCluster,akEdge,akOrigin,gwData,scData,ocpData,navData]=await Promise.all([
    safe('akamai:aem_split',    ()=>akamai.getAEMSplit()),
    safe('akamai:cluster_split',()=>akamai.getClusterSplit()),
    safe('akamai:edge_metrics', ()=>akamai.getEdgeMetrics()),
    safe('akamai:origin_health',()=>akamai.getOriginHealth()),
    safe('azure',               ()=>azure.getAllGatewayData()),
    safe('3scale',              ()=>threescale.getAllScaleData()),
    safe('ocp',                 ()=>ocp.getAllOCPData()),
    safe('navitaire',           ()=>navitaire.getNavitaireHealth()),
  ]);

  // Only emit numbers that came from upstream — no fake static defaults
  const pct={
    sky: akSplit?.sky ?? null,
    can: akSplit?.can ?? null,
    int1: akCluster?.int1 ?? null,
    int2: akCluster?.int2 ?? null,
    ss: akCluster?.ss ?? null,
  };

  const azureLive=[gwData?.gw1,gwData?.gw2,gwData?.gw3].some(g=>g&&!g.error);
  const sources={
    akamai: (akSplit||akCluster||akEdge||akOrigin) ? 'live' : statusOf(null,'akamai',errors),
    azure: azureLive ? 'live' : statusOf(null,'azure',errors),
    threescale: statusOf(scData,'3scale',errors),
    ocp: statusOf(ocpData,'ocp',errors),
    navitaire: statusOf(navData && navData.status==='healthy', 'navitaire', errors),
  };

  const nodeHealth={
    aem_sky:hc(akOrigin?.sky||'unknown'), aem_can:hc(akOrigin?.can||'unknown'),
    gw1:hc(gwHealth(gwData?.gw1)),
    gw2:hc(gwHealth(gwData?.gw2)),
    gw3:hc(gwHealth(gwData?.gw3)),
    sc1:hc(scData?.sc1?'healthy':'unknown'), sc2:hc(scData?.sc2?'healthy':'unknown'), sc3:hc(scData?.sc3?'healthy':'unknown'),
    sky1:hc(ocpData?.sky1?.health||'unknown'), can1:hc(ocpData?.can1?.health||'unknown'),
    sky2:hc(ocpData?.sky2?.health||'unknown'), can2:hc(ocpData?.can2?.health||'unknown'),
    sky3:hc(ocpData?.sky3?.health||'unknown'), can3:hc(ocpData?.can3?.health||'unknown'),
    nav:hc(navData?.status||'unknown'),
  };

  const nodeStats={
    akamai:{
      'API':'✓ Proxy connected',
      'AEM Split':akSplit?`${pct.sky}% prod / ${pct.can}% canary`:'— waiting for GTM/live auth',
      'Cluster Split':akCluster?`INT1 ${pct.int1}% · INT2 ${pct.int2}% · SS ${pct.ss}%`:'— waiting for GTM/live auth',
      'Edge RPS (prod)':akEdge?.prod?.rps!=null?`${akEdge.prod.rps} req/s`:'—',
      'Edge RPS (can)': akEdge?.canary?.rps!=null?`${akEdge.canary.rps} req/s`:'—',
      'CDN Offload':akEdge?.prod?.offload!=null?`${akEdge.prod.offload}%`:'—',
    },
    aem_sky:{Traffic:pct.sky!=null?`${pct.sky}%`:'—',Health:akOrigin?.sky||'—'},
    aem_can:{Traffic:pct.can!=null?`${pct.can}%`:'—',Health:akOrigin?.can||'—'},
    gw1:gwStat(gwData?.gw1),
    gw2:gwStat(gwData?.gw2),
    gw3:gwStat(gwData?.gw3),
    sc1:scData?.sc1?{'Hits/hr':scData.sc1.hits,RPS:scData.sc1.rps,Endpoint:scData.sc1.endpoint||'—'}:{Status:'pending 3scale creds'},
    sc2:scData?.sc2?{'Hits/hr':scData.sc2.hits,RPS:scData.sc2.rps,Endpoint:scData.sc2.endpoint||'—'}:{Status:'pending 3scale creds'},
    sc3:scData?.sc3?{'Hits/hr':scData.sc3.hits,RPS:scData.sc3.rps,Endpoint:scData.sc3.endpoint||'—'}:{Status:'pending 3scale creds'},
    sky1:ocpData?.sky1?{Pods:`${ocpData.sky1.pods?.running??0}/${ocpData.sky1.pods?.total??0}`,Deploys:ocpData.sky1.deployments?.allReady?'✓ Ready':'⚠ Partial',Health:ocpData.sky1.health}:{Status:'pending OCP token'},
    can1:ocpData?.can1?{Pods:`${ocpData.can1.pods?.running??0}/${ocpData.can1.pods?.total??0}`,Deploys:ocpData.can1.deployments?.allReady?'✓ Ready':'⚠ Partial',Health:ocpData.can1.health}:{Status:'pending OCP token'},
    sky2:ocpData?.sky2?{Pods:`${ocpData.sky2.pods?.running??0}/${ocpData.sky2.pods?.total??0}`,Deploys:ocpData.sky2.deployments?.allReady?'✓ Ready':'⚠ Partial',Health:ocpData.sky2.health}:{Status:'pending OCP token'},
    can2:ocpData?.can2?{Pods:`${ocpData.can2.pods?.running??0}/${ocpData.can2.pods?.total??0}`,Deploys:ocpData.can2.deployments?.allReady?'✓ Ready':'⚠ Partial',Health:ocpData.can2.health}:{Status:'pending OCP token'},
    sky3:ocpData?.sky3?{Pods:`${ocpData.sky3.pods?.running??0}/${ocpData.sky3.pods?.total??0}`,Health:ocpData.sky3.health}:{Status:'pending OCP token'},
    can3:ocpData?.can3?{Pods:`${ocpData.can3.pods?.running??0}/${ocpData.can3.pods?.total??0}`,Health:ocpData.can3.health}:{Status:'pending OCP token'},
    nav:navData?{Status:navData.status,Latency:navData.latencyMs!=null?`${navData.latencyMs}ms`:'—',Consumers:'All 6 NS'}:{Status:'pending Navitaire URL'},
  };

  return{
    ts:new Date().toISOString(),
    pct,
    sources,
    azureMeta:gwData?._meta||null,
    nodeHealth,
    nodeStats,
    errors,
    fromApi:true,
  };
}
module.exports={aggregate};
