'use strict';
const axios=require('axios');
function ready(k){const v=process.env[k];return v&&v!=='PENDING'&&v.trim()!=='';}
const aBase=()=>`https://${process.env.THREESCALE_ADMIN_HOST}/admin/api`;
const sBase=()=>`https://${process.env.THREESCALE_ADMIN_HOST}/stats`;
const tok=()=>process.env.THREESCALE_ACCESS_TOKEN;
async function usage(id){const{data}=await axios.get(`${sBase()}/services/${id}/usage.json?access_token=${tok()}&metric_name=hits&period=hour`,{timeout:10000});const t=data.total||0;return{hits:t,rps:+(t/3600).toFixed(2)};}
async function proxy(id){const{data}=await axios.get(`${aBase()}/services/${id}/proxy.json?access_token=${tok()}`,{timeout:10000});return{endpoint:data.proxy?.endpoint||''};}
async function getAllScaleData(){
  if(!ready('THREESCALE_ADMIN_HOST')){console.log('[3scale] Not configured');return null;}
  const svcs={sc1:process.env.THREESCALE_SVC_INT1,sc2:process.env.THREESCALE_SVC_INT2,sc3:process.env.THREESCALE_SVC_SS};
  const res={};
  await Promise.all(Object.entries(svcs).map(async([k,id])=>{
    if(!ready('THREESCALE_SVC_INT1')){res[k]=null;return;}
    try{const[u,p]=await Promise.all([usage(id),proxy(id)]);res[k]={...u,...p,serviceId:id};}
    catch(e){console.error(`[3scale] ${id}:`,e.message);res[k]=null;}
  }));
  return res;
}
module.exports={getAllScaleData};
