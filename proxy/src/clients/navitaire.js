'use strict';
const axios=require('axios');const https=require('https');
const agent=new https.Agent({rejectUnauthorized:false});
function ready(k){const v=process.env[k];return v&&v!=='PENDING'&&v.trim()!=='';}
async function getNavitaireHealth(){
  if(!ready('NAVITAIRE_HEALTH_URL')){console.log('[Navitaire] Not configured');return null;}
  try{
    const t=Date.now();
    const{data,status}=await axios.get(process.env.NAVITAIRE_HEALTH_URL,{
      headers:{'X-API-Key':process.env.NAVITAIRE_API_KEY,Accept:'application/json'},
      httpsAgent:agent,timeout:8000,validateStatus:s=>s<600
    });
    const ms=Date.now()-t;
    const up=status<300&&(data?.status==='UP'||data?.status==='healthy'||data?.healthy===true);
    return{status:up?'healthy':status<500?'degraded':'error',latencyMs:ms,httpStatus:status};
  }catch(e){console.error('[Navitaire]',e.message);return{status:'error',latencyMs:null};}
}
module.exports={getNavitaireHealth};
