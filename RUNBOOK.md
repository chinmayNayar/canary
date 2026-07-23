# IndiGo Canary Dashboard — Live Integration Runbook
**Team:** IGA_Infra_OCP_L3  
**System:** `canary_live.html` + `indigo-canary-proxy`

---

## Architecture Overview

```
Browser (canary_live.html)
  │  polls every 60 s
  ▼
canary-proxy  (Node.js, port 4000, deployed in skyplus-prod namespace)
  │  parallel fetches every 60 s
  ├──► Akamai API  (EdgeGrid HMAC auth)
  │      GTM → traffic split %s
  │      Reporting API → edge RPS
  │      GTM status → origin health
  ├──► Azure Management API  (OAuth2 client_credentials)
  │      App GW INT1/INT2/SS → backend health + metrics
  ├──► 3scale Admin API  (access token)
  │      Services INT1/INT2/SS → RPS, hits
  ├──► OCP API servers × 3 clusters  (SA bearer token)
  │      skyplus-prod + skyplus-canary → pod counts, deployment status
  └──► Navitaire health endpoint  (API key)
         → UP/DOWN + latency
```

---

## Step 1 — Collect Credentials

### 1a. Akamai
**Who to ask:** CDN Ops / Akamai account team

1. Log in to [Akamai Control Center](https://control.akamai.com)
2. Go to **Identity & Access Management → API Clients**
3. Click **Create API Client**
4. Assign permissions:
   - `GTM Config API`: READ
   - `Reporting API`: READ
5. Generate and **download the `.edgerc` file** — it contains:
   ```
   [default]
   client_secret = ...
   host          = akab-xxxxxxxx.luna.akamaiapis.net
   access_token  = akab-xxxxxxxx
   client_token  = akab-xxxxxxxx
   ```
6. Also get from them:
   - **GTM domain name** (e.g. `indigo.akadns.net`)  
     Location: Control Center → Global Traffic Management
   - **GTM property names** for AEM LB, SkyPlus LB, Canary LB  
     Location: GTM → your domain → Properties
   - **CP Codes** for prod and canary  
     Location: Control Center → CDN → CP Codes → filter by `goindigo.in`

### 1b. Azure App Gateway
**Who to ask:** Cloud Ops / Azure admin

1. Log in to Azure Portal
2. Note:
   - **Subscription ID**: Portal → Subscriptions
   - **Resource Group**: Portal → Resource Groups (find the OCP one)
   - **App Gateway names**: Portal → Application Gateways (INT1, INT2, SS)
3. Create a Service Principal:
   ```bash
   az ad sp create-for-rbac \
     --name "canary-dashboard-reader" \
     --role Reader \
     --scopes /subscriptions/<SUBSCRIPTION_ID>/resourceGroups/<RESOURCE_GROUP>
   ```
   This outputs `appId` (Client ID), `password` (Client Secret), `tenant` (Tenant ID).

### 1c. 3scale
**Who to ask:** Red Hat / 3scale admin

1. Log in to 3scale Admin Portal (e.g. `https://indigo-admin.3scale.net`)
2. Go to **Account Settings → Personal → Tokens**
3. Click **Add Access Token**
4. Scopes: **Account Management API** + **Analytics**
5. Copy the token
6. Also get:
   - The admin host URL
   - Service IDs: Dashboard → APIs → click each API → note the numeric ID in the URL

### 1d. OCP Clusters
**Who to ask:** Platform team / yourself (you have L3 access)

Run on each cluster (INT1, INT2, SS):
```bash
# 1. Get API server URL
oc cluster-info | grep "Kubernetes control plane"

# 2. Create read-only service account (once per cluster)
oc create serviceaccount canary-dashboard -n skyplus-prod
oc create serviceaccount canary-dashboard -n skyplus-canary

# 3. Grant read permissions
oc policy add-role-to-user view \
  system:serviceaccount:skyplus-prod:canary-dashboard \
  -n skyplus-prod
oc policy add-role-to-user view \
  system:serviceaccount:skyplus-prod:canary-dashboard \
  -n skyplus-canary

# 4. Get long-lived token (OCP 4.11+)
oc create token canary-dashboard -n skyplus-prod --duration=8760h
```
Repeat `oc create token` for each cluster and note the output.

### 1e. Navitaire
**Who to ask:** PSS / Integration team

Ask for:
- Health endpoint URL (e.g. `https://navitaire.indigo.internal/health`)
- Auth method: API Key header? Basic auth? mTLS?
- Expected response format: `{"status":"UP"}` or similar

---

## Step 2 — Configure the Proxy

```bash
cd indigo-live/proxy
cp .env.example .env
```

Edit `.env` and fill in every value from Step 1.

Test locally:
```bash
npm install
node src/server.js
```

In another terminal:
```bash
curl http://localhost:4000/api/health
curl http://localhost:4000/api/live | jq .
```

You should see the payload with real `pct`, `nodeHealth`, and `nodeStats` values.

---

## Step 3 — Set the Proxy URL in the Dashboard

Open `dashboard/canary_live.html` and find:

```javascript
const PROXY_URL = 'http://localhost:4000';
```

Change to your deployed proxy URL:
```javascript
const PROXY_URL = 'https://canary-proxy-skyplus-prod.apps.int1.indigo.internal';
```

---

## Step 4 — Deploy the Proxy to OCP

```bash
cd indigo-live

# 1. Fill in k8s/proxy-deployment.yaml with your actual secret values

# 2. Create the ConfigMap with source code
chmod +x k8s/proxy-configmap.sh
./k8s/proxy-configmap.sh

# 3. Apply the deployment
oc apply -f k8s/proxy-deployment.yaml

# 4. Verify
oc get pods -n skyplus-prod -l app=canary-proxy
oc logs -n skyplus-prod -l app=canary-proxy -f

# 5. Get the route URL
oc get route canary-proxy -n skyplus-prod
```

Update `PROXY_URL` in the dashboard with the route URL.

---

## Step 5 — Serve the Dashboard

The dashboard is a static HTML file. Serve it however works for IndiGo:

**Option A — nginx pod in OCP**
```bash
oc create configmap canary-dashboard \
  --from-file=dashboard/canary_live.html \
  -n skyplus-prod
# Then deploy a simple nginx pod that mounts this ConfigMap
```

**Option B — serve directly from a pod**
```bash
python3 -m http.server 8080 --directory dashboard/
```

**Option C — host on any internal web server** (Apache, nginx, IIS)  
Just copy `dashboard/canary_live.html` to the web root.

---

## What You See When It's Working

| What changes | Driven by |
|---|---|
| AEM Traffic Split sliders auto-update | Akamai GTM weights |
| Cluster split (INT1/INT2/SS) sliders update | Akamai GTM weights |
| App GW nodes glow amber/red if backend unhealthy | Azure backend health API |
| Info card for any node shows live stats in green | Aggregated payload |
| Status badge bottom-right shows `LIVE · HH:MM:SS` | Proxy poll success |
| Status badge shows `OFFLINE` in red | Proxy unreachable |
| Press `L` | Force immediate re-poll |

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `OFFLINE` badge | Proxy not reachable | Check `oc get pods`, check PROXY_URL, check CORS |
| Sliders stuck | Akamai GTM call failing | Check `.edgerc` values, check GTM domain/property names |
| App GW nodes always red | Azure SP token issue | Re-check Tenant ID, Client ID, Secret; verify Reader role |
| 3scale stats all `—` | Access token or service ID wrong | Verify token scope includes Analytics |
| OCP pod counts `—` | SA token expired or wrong namespace name | Re-run `oc create token`, check `OCP_NS_PROD` |
| Navitaire `error` | Health URL unreachable from proxy pod | Check network policy, test `curl` from inside proxy pod |
| CORS error in browser | Dashboard origin not in ALLOWED_ORIGINS | Add dashboard origin to `ALLOWED_ORIGINS` in `server.js` |

---

## Polling Sequence Diagram

```
t=0s    Dashboard loads  →  fetch /api/live  →  proxy returns cached payload
t=0s    Proxy starts background poll (all 5 sources in parallel, ~5-15 s total)
t=60s   Dashboard re-polls  /api/live  →  gets updated payload
t=60s   Proxy triggers next background poll
...
```

The cache TTL is 55 s so dashboard always gets a fresh payload on the 60 s poll.

---

*For questions ping @shivang on IGA Slack or open an issue on github.com/shivangnayar-dev*
