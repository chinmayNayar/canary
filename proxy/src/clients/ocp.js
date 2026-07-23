'use strict';
const https=require('https');const axios=require('axios');
const agent=new https.Agent({rejectUnauthorized:false});
function ready(k){const v=process.env[k];return v&&v!=='PENDING'&&v.trim()!=='';}
async function kGet(api,tok,path){const{data}=await axios.get(api+path,{headers:{Authorization:`Bearer ${tok}`},httpsAgent:agent,timeout:10000});return data;}
async function pods(api,tok,ns){const d=await kGet(api,tok,`/api/v1/namespaces/${ns}/pods`);const c={running:0,pending:0,failed:0,total:(d.items||[]).length};(d.items||[]).forEach(p=>{const ph=p.status?.phase?.toLowerCase()||'';if(ph==='running')c.running++;else if(ph==='pending')c.pending++;else if(ph==='failed')c.failed++;});return c;}
async function deps(api,tok,ns){const d=await kGet(api,tok,`/apis/apps/v1/namespaces/${ns}/deployments`);let r=0,t=0;(d.items||[]).forEach(x=>{t+=x.spec?.replicas||0;r+=x.status?.readyReplicas||0;});return{ready:r,desired:t,allReady:r>=t&&t>0};}
function health(p,d){if(!p||p.total===0)return'unknown';if(p.failed>0||!d.allReady)return'degraded';if(p.running===p.total)return'healthy';return'degraded';}
async function cluster(key,api,tok){
  const np=process.env.OCP_NS_PROD,nc=process.env.OCP_NS_CANARY;
  async function ns(n){const[p,d]=await Promise.all([pods(api,tok,n),deps(api,tok,n)]);return{pods:p,deployments:d,health:health(p,d)};}
  try{const[s,c]=await Promise.all([ns(np),ns(nc)]);return{sky:s,can:c};}
  catch(e){console.error(`[OCP] ${key}:`,e.message);return{sky:null,can:null};}
}
async function getAllOCPData(){
  if(!ready('OCP_INT1_API')){console.log('[OCP] Not configured');return null;}
  const[i1,i2,ss]=await Promise.all([
    cluster('int1',process.env.OCP_INT1_API,process.env.OCP_INT1_TOKEN),
    cluster('int2',process.env.OCP_INT2_API,process.env.OCP_INT2_TOKEN),
    cluster('ss',  process.env.OCP_SS_API,  process.env.OCP_SS_TOKEN),
  ]);
  return{sky1:i1.sky,can1:i1.can,sky2:i2.sky,can2:i2.can,sky3:ss.sky,can3:ss.can};
}
module.exports={getAllOCPData};
