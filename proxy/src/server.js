'use strict';
require('dotenv').config();
const express   = require('express');
const cors      = require('cors');
const NodeCache = require('node-cache');
const {aggregate} = require('./aggregator');
const akamai      = require('./clients/akamai');

const app   = express();
const cache = new NodeCache({stdTTL:parseInt(process.env.CACHE_TTL_SECONDS||'55')});
const PORT  = parseInt(process.env.PORT||'4000');
const POLL  = parseInt(process.env.POLL_INTERVAL_MS||'60000');

app.use(cors({origin:'*'}));
app.use(express.json());

let lastPayload=null, pollError=null, credCheck=null;

// ── STARTUP ───────────────────────────────────────────────────────────
(async()=>{
  console.log('\n╔══════════════════════════════════════════╗');
  console.log('║   IndiGo Canary Live Dashboard Proxy     ║');
  console.log('╚══════════════════════════════════════════╝');
  console.log(`Host: ${process.env.AKAMAI_HOST}`);
  console.log('Verifying Akamai credentials...');
  credCheck = await akamai.verifyCredentials();
  if(credCheck.ok){
    console.log(`✅ Akamai auth OK${credCheck.username?' — '+credCheck.username:''}`);
    if(credCheck.note) console.log('   '+credCheck.note);
  } else {
    console.error('❌ Akamai auth FAILED:',credCheck.error);
  }

  // Auto-discover GTM domain if not set
  if(process.env.AKAMAI_GTM_DOMAIN==='AUTODISCOVER'){
    console.log('\n🔍 Auto-discovering GTM domains...');
    const domains = await akamai.discoverGTMDomains();
    if(Array.isArray(domains)&&domains.length>0){
      console.log('══════════════════════════════════════════');
      console.log('  FOUND GTM DOMAINS:');
      domains.forEach(d=>console.log(`  → ${d.name}  (${d.type})`));
      console.log('');
      console.log('  ACTION REQUIRED:');
      console.log('  1. Copy the domain name above');
      console.log('  2. Open proxy/.env');
      console.log(`  3. Change: AKAMAI_GTM_DOMAIN=AUTODISCOVER`);
      console.log(`     To:     AKAMAI_GTM_DOMAIN=${domains[0].name}`);
      console.log('  4. Save .env and re-run START.bat / start.sh');
      console.log('══════════════════════════════════════════');
    } else {
      console.log('  Could not auto-discover domains:', JSON.stringify(domains));
    }
  } else if(process.env.AKAMAI_GTM_DOMAIN && process.env.AKAMAI_GTM_DOMAIN!=='AUTODISCOVER'){
    console.log(`GTM Domain: ${process.env.AKAMAI_GTM_DOMAIN}`);
    console.log(`GTM Prop:   ${process.env.AKAMAI_GTM_PROP_AEM}`);
    console.log(`CP Code:    ${process.env.AKAMAI_CP_CODE_PROD}`);
  }
  console.log('');
})();

// ── POLL ─────────────────────────────────────────────────────────────
async function poll(){
  try{
    console.log(`[${new Date().toLocaleTimeString()}] Polling...`);
    const payload=await aggregate();
    cache.set('live',payload);
    lastPayload=payload;
    pollError=null;
    const ok=payload.errors.length===0;
    console.log(`[${new Date().toLocaleTimeString()}] Done. Sources OK: ${ok?'all':'partial'} | Errors: ${payload.errors.length}`);
    payload.errors.forEach(e=>console.warn('  ⚠',e));
  }catch(e){
    pollError=e.message;
    console.error('Poll failed:',e.message);
  }
}
poll();
setInterval(poll,POLL);

// ── API ───────────────────────────────────────────────────────────────
app.get('/api/live',(req,res)=>{
  const c=cache.get('live');
  if(c)      return res.json({ok:true,data:c});
  if(lastPayload) return res.json({ok:true,data:lastPayload,stale:true});
  if(pollError)   return res.status(503).json({ok:false,error:pollError});
  res.status(503).json({ok:false,error:'Starting up — try again in 5 seconds'});
});
app.get('/api/health',(req,res)=>res.json({ok:true,uptime:Math.round(process.uptime()),lastPoll:lastPayload?.ts||null,akamaiAuth:credCheck,pollError}));
app.post('/api/poll',async(req,res)=>{
  if(process.env.POLL_SECRET&&req.headers['x-poll-secret']!==process.env.POLL_SECRET)return res.status(403).json({ok:false});
  await poll();res.json({ok:true,data:cache.get('live')});
});
app.get('/api/verify-akamai',async(req,res)=>res.json(await akamai.verifyCredentials()));
app.get('/api/discover/gtm-domains',async(req,res)=>res.json(await akamai.discoverGTMDomains()));
app.get('/api/discover/gtm-properties',async(req,res)=>{
  const d=req.query.domain;
  if(!d)return res.status(400).json({error:'Pass ?domain=your.domain.akadns.net'});
  res.json(await akamai.discoverProperties(d));
});
app.get('/api/discover/cp-codes',async(req,res)=>res.json(await akamai.discoverCPCodes()));

app.listen(PORT,()=>{
  console.log(`\n🚀 Proxy running → http://localhost:${PORT}`);
  console.log(`   Poll every ${POLL/1000}s`);
  console.log(`   Dashboard: open dashboard/index.html in Chrome`);
  console.log(`   Discovery: http://localhost:${PORT}/api/discover/gtm-domains\n`);
});
