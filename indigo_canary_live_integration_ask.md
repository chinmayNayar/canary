# IndiGo Canary Dashboard — Live Integration Ask Sheet
**For:** IGA_Infra_OCP_L3 Team  
**Purpose:** Connect `canary_final_v17` dashboard to live Akamai, Azure App Gateway, 3scale, and OCP metrics

---

## What the dashboard needs to drive live

The dashboard has **11 nodes** that need real-time data, mapped across 4 systems:

| Layer | Node IDs in diagram | System to poll |
|---|---|---|
| Edge / GSLB | `akamai` | Akamai API |
| Content | `aem_sky`, `aem_can` | Akamai API (origin health) |
| App Gateway | `gw1`, `gw2`, `gw3` | Azure Monitor / App GW API |
| API Gateway | `sc1`, `sc2`, `sc3` | 3scale Admin API |
| OCP Namespaces | `sky1/2/3`, `can1/2/3` | OCP / Datadog |
| PSS Backend | `nav` | Navitaire health endpoint |

---

## 1 · AKAMAI — ask your Akamai account team / CDN ops

### Credentials needed
| What | Where to get it |
|---|---|
| **API Client ID** | Akamai Control Center → Identity & Access → API Clients → Create client |
| **API Client Secret** | Same — generated once at client creation, copy it |
| **Access Token** | Same — part of the `.edgerc` credential block |
| **Host** (your Luna tenant host) | Shown in `.edgerc` as `host = xxxxx.luna.akamaiapis.net` |
| **Property / Config ID** for IndiGo | Akamai Control Center → CDN → Properties → find `6e.com` or `goindigo.in` property → note the `propertyId` |
| **CP Code(s)** for IndiGo traffic | Akamai Control Center → CDN → CP Codes — note all codes under IndiGo |
| **GTM Domain** (for GSLB / traffic split) | Akamai Control Center → GTM → your GTM domain name (e.g. `indigo.akadns.net`) |
| **GTM Property names** | Same page — the property names used for SkyPlus LB, Canary LB, AEM LB |

### Endpoints to poll

```
# Real-time traffic split (what the AEM 90/10 and SkyPlus/Canary slider shows)
GET https://{host}/gtm/v1/domains/{gtm-domain}/properties/{property-name}
→ fields: weights per datacenter / traffic targets

# Edge RPS / bandwidth per CP code (drives edge throughput indicators)
GET https://{host}/reporting-api/v1/reports/bytes-by-cpcode/versions/1/report-executor
→ params: startDate, endDate, metrics=["bytesOffload","hitsOffload"], dimensions=["cpcode"]

# Origin health (drives aem_sky / aem_can node colour)
GET https://{host}/gtm/v1/domains/{gtm-domain}/properties/{aem-property}/status
→ fields: originStatus (ALIVE / DEAD per datacenter)

# Error rate per property (drives edge error badge)
GET https://{host}/reporting-api/v1/reports/hits-by-url/versions/1/report-executor
→ metrics=["edgeHits","originHits","edgeErrors","originErrors"]
```

**Poll interval:** 60 s is the minimum Akamai reporting resolution. Cache the token; it expires in 2 h.

---

## 2 · AZURE APP GATEWAY — ask Azure / cloud ops team

### Credentials needed
| What | Where to get it |
|---|---|
| **Subscription ID** | Azure Portal → Subscriptions |
| **Resource Group** name | Azure Portal → Resource Groups → find the one holding App GWs for IndiGo OCP |
| **App Gateway resource names** | Azure Portal → Application Gateways — names for INT1, INT2, SS/DR gateways |
| **Service Principal** (Client ID + Secret) or Managed Identity | Azure AD → App Registrations → create one with `Reader` role on the resource group; or enable Managed Identity if running on Azure |
| **Tenant ID** | Azure AD → Overview |

### Endpoints to poll

```
# Get token first
POST https://login.microsoftonline.com/{tenant-id}/oauth2/v2.0/token
body: client_id, client_secret, grant_type=client_credentials, scope=https://management.azure.com/.default

# Backend health (drives gw1/gw2/gw3 node health colour)
POST https://management.azure.com/subscriptions/{sub}/resourceGroups/{rg}/providers/
     Microsoft.Network/applicationGateways/{gw-name}/backendhealth?api-version=2023-05-01
→ fields: backendAddressPools[].backendHttpSettingsCollection[].servers[].health  (Healthy / Unhealthy / Unknown)

# Metrics — RPS, latency, failed requests (drives edge indicators on gw nodes)
GET https://management.azure.com/subscriptions/{sub}/resourceGroups/{rg}/providers/
    Microsoft.Network/applicationGateways/{gw-name}/providers/microsoft.insights/metrics
    ?api-version=2019-07-01&metricnames=Throughput,FailedRequests,HealthyHostCount,UnhealthyHostCount
    &aggregation=Average&interval=PT1M
```

**Poll interval:** PT1M (1 min) is the minimum Azure Monitor resolution.

---

## 3 · 3SCALE API GATEWAY — ask your Red Hat / 3scale admin

### Credentials needed
| What | Where to get it |
|---|---|
| **Admin API access token** | 3scale Admin Portal (e.g. `https://indigo-admin.3scale.net`) → Account Settings → Tokens → Add Access Token (scope: Account Management API + Analytics) |
| **Admin Portal host** | The `*.3scale.net` subdomain assigned to IndiGo, or your self-managed host |
| **Service IDs** for prod and canary | Admin Portal → Dashboard → APIs — note the numeric `service_id` for each API product |
| **Account ID** (if self-managed) | Admin Portal → Account Settings |

### Endpoints to poll

```
# Traffic summary per service — drives RPS on sc1/sc2/sc3 nodes
GET https://{admin-host}/stats/services/{service-id}/usage.json
    ?access_token={token}&metric_name=hits&period=hour
→ fields: total (hits in last hour), max_value

# Backend / proxy health
GET https://{admin-host}/admin/api/services/{service-id}/proxy.json
    ?access_token={token}
→ fields: proxy.endpoint (lets you confirm live routing target)

# Rate limit status (optional — for showing throttle events)
GET https://{admin-host}/stats/services/{service-id}/usage.json
    ?access_token={token}&metric_name=hits&period=minute
→ poll every 60 s; compare to limits to flag throttling
```

---

## 4 · OCP NAMESPACES — ask your OCP / platform team

These drive the `sky1`, `sky2`, `sky3`, `can1`, `can2`, `can3` namespace nodes.

### Credentials needed
| What | Where to get it |
|---|---|
| **OCP API server URLs** | `oc cluster-info` on INT1, INT2, SS clusters — gives `https://api.{cluster}.{domain}:6443` |
| **Service Account token** (read-only) | `oc create sa canary-dashboard -n <namespace>` then `oc create token canary-dashboard -n <namespace>` |
| **Namespace names** | Should be `skyplus-prod` / `skyplus-canary` (or whatever your NS names are — confirm with team) |

### Endpoints to poll

```
# Pod health count per namespace — drives NS node health
GET {api-server}/api/v1/namespaces/{namespace}/pods
    Header: Authorization: Bearer {token}
→ count items[].status.phase == "Running" vs "Pending"/"Failed"

# Deployment rollout status (drives canary blink state)
GET {api-server}/apis/apps/v1/namespaces/{namespace}/deployments
→ fields: status.readyReplicas vs status.replicas

# Resource usage (optional, via metrics-server)
GET {api-server}/apis/metrics.k8s.io/v1beta1/namespaces/{namespace}/pods
→ containers[].usage.cpu / memory
```

**Or via Datadog** (you already have it): use Datadog's API to pull `kubernetes.pods.running` by `kube_namespace` tag — simpler than direct OCP API.

---

## 5 · NAVITAIRE — ask your PSS / integration team

Drives the `nav` node health indicator.

| What to ask | Expected answer |
|---|---|
| Is there a health/ping endpoint? | e.g. `GET https://indigo-navitaire.internal/health` → `{"status":"UP"}` |
| What auth does it need? | Basic auth / API key / mutual TLS |
| Which environment URL for prod? | The internal VIP or hostname reachable from OCP |
| Is canary routed to the same Navitaire or a UAT instance? | Confirm if `nav` node should show one or two health states |

---

## How to wire it into the dashboard

Once you have the credentials, the integration is a lightweight polling layer. Here's the structure to add to `canary_final_v17.html`:

```javascript
// Add inside the existing <script> block

const LIVE = {
  enabled: false,          // flip to true once creds are confirmed
  interval: 60_000,        // poll every 60 s

  async fetchAll() {
    const [akamai, gw, scale, ocp] = await Promise.allSettled([
      this.akamai(),
      this.azureGW(),
      this.threeScale(),
      this.ocp()
    ]);
    this.apply(akamai.value, gw.value, scale.value, ocp.value);
  },

  apply(ak, gw, sc, ocp) {
    // Update pct object (drives slider + edge widths)
    if (ak?.aemSplit)  { pct.sky = ak.aemSplit.sky; pct.can = ak.aemSplit.can; }
    if (ak?.clusterSplit) { pct.int1 = ak.clusterSplit.int1; pct.int2 = ak.clusterSplit.int2; pct.ssd = ak.clusterSplit.ss; }

    // Update node health colours
    N.gw1.healthy = gw?.int1?.healthy;
    N.gw2.healthy = gw?.int2?.healthy;
    N.gw3.healthy = gw?.ss?.healthy;
    N.sc1.rps = sc?.int1?.hits;
    N.sc2.rps = sc?.int2?.hits;
    N.sc3.rps = sc?.ss?.hits;
    N.sky1.pods = ocp?.sky1; N.sky2.pods = ocp?.sky2; N.sky3.pods = ocp?.sky3;
    N.can1.pods = ocp?.can1; N.can2.pods = ocp?.can2; N.can3.pods = ocp?.can3;
  }
};

if (LIVE.enabled) {
  LIVE.fetchAll();
  setInterval(() => LIVE.fetchAll(), LIVE.interval);
}
```

Because all four APIs have CORS restrictions, **run a thin proxy** on a pod inside the cluster (or use a Datadog dashboard backend) rather than calling them directly from the browser.

---

## Summary checklist — exact things to ask

| # | Ask this person | Ask for this |
|---|---|---|
| 1 | Akamai CDN ops | `.edgerc` file (Client ID, Secret, Access Token, Host) + GTM domain name + GTM property names for SkyPlus LB & Canary LB + CP codes for `goindigo.in` |
| 2 | Akamai CDN ops | Property ID for `goindigo.in` / `6e.com` in Luna |
| 3 | Azure / Cloud ops | App Gateway resource names for INT1, INT2, SS + Subscription ID + Resource Group name + Service Principal with Reader role (Client ID + Secret + Tenant ID) |
| 4 | Red Hat / 3scale admin | Admin portal hostname + Access token (Account Mgmt + Analytics scope) + Service IDs for prod and canary APIs |
| 5 | OCP platform team | API server URLs for INT1, INT2, SS + read-only SA token for `skyplus-prod` and `skyplus-canary` namespaces (or Datadog API key if pulling from DD) |
| 6 | PSS / integration team | Navitaire health endpoint URL + auth method (API key / mTLS / basic) |

---

*Once items 1–6 are confirmed, the `LIVE` block above can be enabled and each `fetch*` method filled in with the exact URLs from this sheet.*
