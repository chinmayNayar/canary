'use strict';
const axios = require('axios');
function ready(k) { const v=process.env[k]; return v&&v!=='PENDING'&&v.trim()!==''; }

let _token=null,_exp=0;
async function getToken(){
  if(_token&&Date.now()<_exp-300000)return _token;
  const{data}=await axios.post(
    `https://login.microsoftonline.com/${process.env.AZURE_TENANT_ID}/oauth2/v2.0/token`,
    new URLSearchParams({client_id:process.env.AZURE_CLIENT_ID,client_secret:process.env.AZURE_CLIENT_SECRET,
      grant_type:'client_credentials',scope:'https://management.azure.com/.default'}).toString(),
    {headers:{'Content-Type':'application/x-www-form-urlencoded'},timeout:10000}
  );
  _token=data.access_token; _exp=Date.now()+data.expires_in*1000; return _token;
}
function base(){return `https://management.azure.com/subscriptions/${process.env.AZURE_SUBSCRIPTION_ID}/resourceGroups/${process.env.AZURE_RESOURCE_GROUP}/providers/Microsoft.Network/applicationGateways`;}
async function getBackendHealth(gw){
  const tok=await getToken();
  const r=await axios.post(`${base()}/${gw}/backendhealth?api-version=2023-05-01`,{},{headers:{Authorization:`Bearer ${tok}`},timeout:20000,validateStatus:s=>s===200||s===202});
  let d=r.data;
  if(r.status===202){const loc=r.headers['location'];for(let i=0;i<10;i++){await new Promise(x=>setTimeout(x,2000));const p=await axios.get(loc,{headers:{Authorization:`Bearer ${tok}`},validateStatus:s=>[200,202].includes(s)});if(p.status===200){d=p.data;break;}}}
  let ok=true;const bs=[];
  (d.backendAddressPools||[]).forEach(p=>(p.backendHttpSettingsCollection||[]).forEach(s=>(s.servers||[]).forEach(sv=>{bs.push({name:sv.address,health:sv.health});if(sv.health!=='Healthy')ok=false;})));
  return{healthy:ok,backends:bs};
}
async function getMetrics(gw){
  const tok=await getToken();const sub=process.env.AZURE_SUBSCRIPTION_ID;const rg=process.env.AZURE_RESOURCE_GROUP;
  const url=`https://management.azure.com/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.Network/applicationGateways/${gw}/providers/microsoft.insights/metrics?api-version=2019-07-01&metricnames=Throughput,FailedRequests,HealthyHostCount,UnhealthyHostCount&aggregation=Average&interval=PT1M&timespan=${new Date(Date.now()-300000).toISOString()}/${new Date().toISOString()}`;
  const{data}=await axios.get(url,{headers:{Authorization:`Bearer ${tok}`},timeout:10000});
  function lat(n){const m=(data.value||[]).find(v=>v.name.value===n);if(!m)return 0;const pts=(m.timeseries||[])[0]?.data||[];for(let i=pts.length-1;i>=0;i--)if(pts[i].average!=null)return Math.round(pts[i].average);return 0;}
  return{throughput:lat('Throughput'),failedRequests:lat('FailedRequests'),healthyHosts:lat('HealthyHostCount'),unhealthyHosts:lat('UnhealthyHostCount')};
}
async function getAllGatewayData(){
  if(!ready('AZURE_TENANT_ID')){console.log('[Azure] Not configured');return null;}
  const gws={gw1:process.env.AZURE_GW_INT1,gw2:process.env.AZURE_GW_INT2,gw3:process.env.AZURE_GW_SS};
  const res={};
  await Promise.all(Object.entries(gws).map(async([k,gw])=>{
    try{const[h,m]=await Promise.all([getBackendHealth(gw),getMetrics(gw)]);res[k]={...h,...m,name:gw};}
    catch(e){console.error(`[Azure] ${gw}:`,e.message);res[k]=null;}
  }));
  return res;
}
module.exports={getAllGatewayData};
