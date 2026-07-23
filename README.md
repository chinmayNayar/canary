═══════════════════════════════════════════════════════════
 IndiGo Canary Live Dashboard
 IGA_Infra_OCP_L3 — Shivang Nayar
═══════════════════════════════════════════════════════════

HOW TO RUN (Windows Office Laptop)
────────────────────────────────────────────────────────────
1. Make sure Node.js is installed
   → https://nodejs.org → Download LTS → Install → Restart PC

2. Double-click START.bat

3. A black terminal window opens — KEEP IT OPEN

4. Chrome opens automatically with the live dashboard

That's it.
═══════════════════════════════════════════════════════════

WHAT YOU WILL SEE
────────────────────────────────────────────────────────────
The full canary architecture diagram lights up immediately.

TOP BAR (centre of screen):
  AEM Split: 90% prod / 10% canary    ← from Akamai GTM live
  Cluster Split: INT1 50% INT2 49% SS 1%
  Edge RPS: 142 req/s                 ← from CP code 1984356
  Last Poll: 14:32:01

SOURCE PILLS (just below top bar):
  ● Akamai  ● Azure GW  ● 3scale  ● OCP  ● Navitaire
  Green = live data   Grey = creds pending   Red = error

STATUS BADGE (bottom right):
  LIVE · 14:32:01 = everything working
  PROXY OFFLINE   = START.bat is not running

CLICK ANY NODE = info card with live stats in green
═══════════════════════════════════════════════════════════

FIRST RUN — ONE EXTRA STEP FOR GTM LIVE DATA
────────────────────────────────────────────────────────────
The terminal will print something like:

  FOUND GTM DOMAINS:
  → indigo.akadns.net  (weighted)

  ACTION REQUIRED:
  1. Open proxy/.env in Notepad
  2. Change AKAMAI_GTM_DOMAIN=AUTODISCOVER
     To     AKAMAI_GTM_DOMAIN=indigo.akadns.net
  3. Save the file
  4. Close and re-run START.bat

After that, AEM split % and cluster split % will show live.
═══════════════════════════════════════════════════════════

KEYBOARD SHORTCUTS (while dashboard is open)
────────────────────────────────────────────────────────────
  L = force immediate re-poll (don't wait 60s)
  D = open discovery panel (find GTM domains, test creds)
═══════════════════════════════════════════════════════════

ADDING MORE CREDENTIALS LATER
────────────────────────────────────────────────────────────
Open proxy/.env in Notepad and fill in:

  AZURE_* values   → from Azure team → Azure GW nodes go green
  THREESCALE_*     → from 3scale admin → 3scale nodes go green
  OCP_*            → run: oc create token → NS nodes go green
  NAVITAIRE_*      → from PSS team → Navitaire node goes green

Save .env and re-run START.bat. Each source lights up as you add it.
═══════════════════════════════════════════════════════════

FILE STRUCTURE
────────────────────────────────────────────────────────────
indigo-canary-live/
  START.bat              ← double-click this (Windows)
  start.sh               ← run this (Mac/Linux)
  README.txt             ← you are here
  proxy/
    .env                 ← credentials (edit this to add more)
    package.json
    src/
      server.js
      aggregator.js
      clients/
        akamai.js
        azure.js
        threescale.js
        ocp.js
        navitaire.js
  dashboard/
    index.html           ← the dashboard (auto-opens)
═══════════════════════════════════════════════════════════
