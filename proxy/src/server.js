'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const express   = require('express');
const cors      = require('cors');
const NodeCache = require('node-cache');
const {aggregate} = require('./aggregator');
const akamai      = require('./clients/akamai');
const azure       = require('./clients/azure');

const app   = express();
const cache = new NodeCache({stdTTL:parseInt(process.env.CACHE_TTL_SECONDS||'55')});
const PORT  = parseInt(process.env.PORT||'4000');
const POLL  = parseInt(process.env.POLL_INTERVAL_MS||'60000');
const DASHBOARD = path.join(__dirname, '..', '..', 'dashboard');

app.use(cors({origin:'*'}));
app.use(express.json());
app.use((req,res,next)=>{
  res.set('Cache-Control','no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma','no-cache');
  res.set('Expires','0');
  next();
});

let lastPayload=null, pollError=null, credCheck=null, pollCount=0, lastPollAt=null;
const sseClients=new Set();

function broadcast(payload, meta={}){
  const body=JSON.stringify({ok:true, data:payload, ...meta, pollCount, connected:true});
  for(const res of sseClients){
    try{ res.write(`event: live\ndata: ${body}\n\n`); }
    catch(_){ sseClients.delete(res); }
  }
}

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
      console.log('  4. Save .env and re-run start.sh');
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
    console.log(`[${new Date().toLocaleTimeString()}] Polling upstream APIs...`);
    const payload=await aggregate();
    cache.set('live',payload);
    lastPayload=payload;
    lastPollAt=new Date().toISOString();
    pollCount++;
    pollError=null;
    const liveSources=Object.entries(payload.sources||{}).filter(([,v])=>v==='live').map(([k])=>k);
    console.log(`[${new Date().toLocaleTimeString()}] Done. Live sources: ${liveSources.join(', ')||'none'} | Errors: ${payload.errors.length}`);
    payload.errors.forEach(e=>console.warn('  ⚠',e));
    broadcast(payload,{event:'poll', lastPollAt});
  }catch(e){
    pollError=e.message;
    console.error('Poll failed:',e.message);
  }
}
poll();
setInterval(poll,POLL);

// Keep SSE connections alive
setInterval(()=>{
  for(const res of sseClients){
    try{ res.write(`: ping ${Date.now()}\n\n`); }
    catch(_){ sseClients.delete(res); }
  }
},15000);

// ── API ───────────────────────────────────────────────────────────────
app.get('/api/live',(req,res)=>{
  const c=cache.get('live');
  const meta={pollCount, lastPollAt, connected:true};
  if(c)      return res.json({ok:true,data:c,...meta});
  if(lastPayload) return res.json({ok:true,data:lastPayload,stale:true,...meta});
  if(pollError)   return res.status(503).json({ok:false,error:pollError,...meta});
  res.status(503).json({ok:false,error:'Starting up — try again in 5 seconds',...meta});
});

app.get('/api/stream',(req,res)=>{
  res.writeHead(200,{
    'Content-Type':'text/event-stream',
    'Cache-Control':'no-cache, no-transform',
    'Connection':'keep-alive',
    'X-Accel-Buffering':'no',
  });
  if(typeof res.flushHeaders==='function') res.flushHeaders();
  sseClients.add(res);
  res.write(`event: hello\ndata: ${JSON.stringify({ok:true,connected:true,pollCount,lastPollAt})}\n\n`);
  if(lastPayload){
    res.write(`event: live\ndata: ${JSON.stringify({ok:true,data:lastPayload,pollCount,lastPollAt,connected:true})}\n\n`);
  }
  req.on('close',()=>sseClients.delete(res));
});

app.get('/api/health',(req,res)=>res.json({
  ok:true,
  connected:true,
  uptime:Math.round(process.uptime()),
  pollCount,
  lastPoll:lastPollAt||lastPayload?.ts||null,
  akamaiAuth:credCheck,
  pollError,
  sources:lastPayload?.sources||null,
  clients:sseClients.size,
}));

app.post('/api/poll',async(req,res)=>{
  const secret=process.env.POLL_SECRET;
  // Allow local force-refresh; only enforce when a real secret is configured
  if(secret && secret!=='change-me' && req.headers['x-poll-secret']!==secret){
    return res.status(403).json({ok:false});
  }
  await poll();res.json({ok:true,data:cache.get('live'),pollCount,lastPollAt});
});
app.get('/api/verify-akamai',async(req,res)=>res.json(await akamai.verifyCredentials()));
app.get('/api/verify-azure',async(req,res)=>res.json(await azure.verifyCredentials()));
app.get('/api/discover/azure-gateways',async(req,res)=>{
  try{
    azure.resetDiscovery();
    const appGws=await azure.listApplicationGateways();
    const lbs=await azure.listLoadBalancers();
    const mapped=await azure.resolveGatewayNames();
    res.json({
      ok:true,
      applicationGateways:appGws,
      loadBalancers:lbs,
      mapped,
      note:(appGws.gateways||[]).length
        ?'Using Application Gateways'
        :'No App Gateways — dashboard uses Azure Load Balancers (ARO/OCP).',
    });
  }catch(err){
    res.status(500).json({ok:false,error:err.response?.data?.error?.message||err.message});
  }
});
app.get('/api/discover/gtm-domains',async(req,res)=>res.json(await akamai.discoverGTMDomains()));
app.get('/api/discover/gtm-properties',async(req,res)=>{
  const d=req.query.domain;
  if(!d)return res.status(400).json({error:'Pass ?domain=your.domain.akadns.net'});
  res.json(await akamai.discoverProperties(d));
});
app.get('/api/discover/cp-codes',async(req,res)=>res.json(await akamai.discoverCPCodes()));

// Serve live dashboard from the same origin as the API
app.use(express.static(DASHBOARD, {etag:false, lastModified:false, setHeaders(res){
  res.set('Cache-Control','no-store');
}}));
app.get('/',(req,res)=>res.sendFile(path.join(DASHBOARD,'index.html')));

app.listen(PORT,()=>{
  console.log(`\n🚀 Proxy running → http://localhost:${PORT}`);
  console.log(`   Dashboard (live) → http://localhost:${PORT}/`);
  console.log(`   API live         → http://localhost:${PORT}/api/live`);
  console.log(`   API stream (SSE) → http://localhost:${PORT}/api/stream`);
  console.log(`   Upstream poll every ${POLL/1000}s\n`);
});
