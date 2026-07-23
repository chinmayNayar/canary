# IndiGo Canary Dashboard — Live Integration Ask Sheet
**For:** IGA_Infra_OCP_L3 Team  
**Purpose:** Connect `canary_final_v17` dashboard to live Akamai, Azure App Gateway, 3scale, OCP, and Navitaire metrics  
**Dashboard:** `canary_final_v17`

---

## What the dashboard needs to drive live

| Layer | Node IDs in diagram | System to poll |
|---|---|---|
| Edge / GSLB | `akamai` | Akamai API |
| Content | `aem_sky`, `aem_can` | Akamai API (origin health) |
| App Gateway | `gw1`, `gw2`, `gw3` | Azure Monitor / App GW API |
| API Gateway | `sc1`, `sc2`, `sc3` | 3scale Admin API |
| OCP Namespaces | `sky1/2/3`, `can1/2/3` | OCP / Datadog |
| PSS Backend | `nav` | Navitaire health endpoint |

---

## Email drafts — request credentials & configuration

Copy/paste the drafts below to each owning team.

---

### Email 1: To the Akamai Account / CDN Ops Team

**Subject:** Request for Akamai API Credentials & Configuration for Live Canary Dashboard (`canary_final_v17`)

Hi CDN Ops / Akamai Team,

The OCP Team (`IGA_Infra_OCP_L3`) is currently integrating our `canary_final_v17` dashboard to pull live metrics and health indicators for our canary production setup.

To enable real-time tracking for Edge/GSLB traffic splits and origin health, could you please provide us with the following credentials and details?

**1. API Credentials (`.edgerc` block):**

* **API Client ID**
* **API Client Secret**
* **Access Token**
* **Host** (Luna tenant host, e.g., `xxxxx.luna.akamaiapis.net`)

(Note: The API Client requires READ access to `GTM Config API` and `Reporting API`).

**2. Configuration & Property Details:**

* **Property / Config ID:** For `goindigo.in` / `6e.com` in Luna.
* **CP Codes:** All CP codes associated with IndiGo traffic.
* **GTM Domain:** Domain name used for GSLB / traffic split (e.g., `indigo.akadns.net`).
* **GTM Property Names:** Property names used for SkyPlus LB, Canary LB, and AEM LB.

We will be polling the endpoints for GTM real-time traffic splits, Edge RPS/bandwidth, origin health, and error rates at 60-second intervals.

Please let us know if you need any further context.

Thanks & regards,  
**OCP Team (`IGA_Infra_OCP_L3`)**

---

### Email 2: To the Azure / Cloud Ops Team

**Subject:** Request for Azure App Gateway Service Principal & Resource Details for Canary Dashboard

Hi Cloud Ops Team,

The OCP Team (`IGA_Infra_OCP_L3`) is building a live integration for our `canary_final_v17` production dashboard. We need to connect to Azure App Gateway metrics to drive real-time health and throughput statuses for nodes `gw1`, `gw2`, and `gw3`.

Could you please share the following details and create a read-only Service Principal for us?

**1. Service Principal Details:**

* **Client ID (App ID)**
* **Client Secret**
* **Tenant ID**

(Please grant this Service Principal the `Reader` role scoped to the Resource Group hosting our App Gateways).

**2. Azure Environment Identifiers:**

* **Subscription ID**
* **Resource Group Name:** The group holding App Gateways for IndiGo OCP.
* **App Gateway Resource Names:** Names for the INT1, INT2, and SS/DR gateways.

We will be polling the Azure Management API for backend health and throughput/error metrics every 60 seconds.

Thank you for your support,  
**OCP Team (`IGA_Infra_OCP_L3`)**

---

### Email 3: To the Red Hat / 3scale Admin Team

**Subject:** Request for 3scale Admin API Token & Service IDs for Live Canary Dashboard Integration

Hi 3scale Admin Team,

The OCP Team (`IGA_Infra_OCP_L3`) is setting up live production polling for the `canary_final_v17` dashboard to monitor API Gateway throughput across nodes `sc1`, `sc2`, and `sc3`.

Could you please provide the following details so we can integrate our proxy with the 3scale Admin API?

**1. API Access Credentials:**

* **Admin API Access Token:** Created via *Account Settings → Tokens* with `Account Management API` and `Analytics` scopes.
* **Admin Portal Host URL:** (e.g., `https://indigo-admin.3scale.net` or self-managed equivalent).

**2. Service & Account Configurations:**

* **Service IDs:** Numeric `service_id`s for both Production and Canary API products.
* **Account ID:** (If applicable for our self-managed deployment).

We plan to poll service usage and proxy endpoints every 60 seconds to reflect traffic summary, RPS, and rate limit status on the live dashboard.

Thanks & regards,  
**OCP Team (`IGA_Infra_OCP_L3`)**

---

### Email 4: To the OCP / Platform Team

**Subject:** Request for OCP API Endpoints & Service Account Tokens for Canary Dashboard Integration

Hi Platform Team,

To power the OCP Namespace nodes (`sky1-3`, `can1-3`) on our live `canary_final_v17` dashboard, the `IGA_Infra_OCP_L3` team needs read-only API access to our OCP clusters.

Could you please assist by providing the following, or confirming if we should generate these using our L3 access?:

**1. API Server Details & Service Accounts:**

* **OCP API Server URLs:** For INT1, INT2, and SS clusters (e.g., `https://api.{cluster}.{domain}:6443`).
* **Read-only Service Account Token:** Generated for `canary-dashboard` across the target namespaces.
* **Namespace Confirmation:** Please confirm if target namespaces are `skyplus-prod` and `skyplus-canary`.

(Alternatively, if preferred, let us know if we should pull these pod metrics via the Datadog API using `kubernetes.pods.running` tagged by `kube_namespace`).

We will use this access to poll pod health states, running counts, and deployment rollout statuses.

Best regards,  
**OCP Team (`IGA_Infra_OCP_L3`)**

---

### Email 5: To the PSS / Integration Team

**Subject:** Request for Navitaire Health Endpoint Details for Live Canary Dashboard Integration

Hi Navitaire / Integration Team,

The OCP Team (`IGA_Infra_OCP_L3`) is setting up live monitoring on our `canary_final_v17` dashboard to display real-time backend health for the Navitaire (`nav`) node.

Could you please share the following details regarding the Navitaire live production setup?:

1. **Health Endpoint URL:** The internal VIP or hostname reachable from OCP (e.g., `https://<navitaire-host>/health`).
2. **Authentication Method:** Required auth details (e.g., API Key header, Basic Auth, or mTLS).
3. **Environment/Target Routing:** Please confirm if the `nav` node should monitor a single backend health state or if canary traffic routes to a separate instance/UAT environment.

This endpoint will be pinged periodically by our cluster proxy to display UP/DOWN status and latency on the canary dashboard.

Thank you,  
**OCP Team (`IGA_Infra_OCP_L3`)**

---

## Summary checklist

| # | Send email to | Ask for |
|---|---|---|
| 1 | Akamai CDN ops | `.edgerc` (Client ID, Secret, Access Token, Host) + Property/Config ID + CP codes + GTM domain + GTM property names |
| 2 | Azure / Cloud ops | Service Principal (Client ID, Secret, Tenant ID, Reader role) + Subscription ID + Resource Group + App Gateway names (INT1/INT2/SS) |
| 3 | Red Hat / 3scale admin | Admin API token (Account Mgmt + Analytics) + Admin Portal host + Service IDs (prod/canary) + Account ID if needed |
| 4 | OCP / Platform team | API server URLs (INT1/INT2/SS) + read-only SA token for `canary-dashboard` + namespace confirmation (`skyplus-prod` / `skyplus-canary`) — or Datadog alternative |
| 5 | PSS / Integration team | Navitaire health URL + auth method + single vs separate canary/UAT routing |

**Poll interval (all systems):** 60 seconds via cluster proxy (not direct browser calls — CORS).

---

*Once replies land, map values into `.env` from `.env.example` and enable live polling on the dashboard proxy.*
