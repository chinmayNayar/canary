# IndiGo Canary — Final

Live canary dashboard proxy and UI.

## Layout

```
final/
  .env                 # live env config (fill remaining FILL_* values)
  .env.example         # template with all required keys
  server.js            # Express proxy
  aggregator.js
  canary_live.html     # dashboard
  clients/             # Akamai, Azure, 3scale, OCP, Navitaire clients
  indigo_canary_live_integration_ask.md
```

## Run

```bash
cd final
cp .env.example .env   # if needed
npm install
npm start
```

- Dashboard data: `http://localhost:4000/api/live`
- Health: `http://localhost:4000/api/health`
- Open `final/canary_live.html` in a browser (proxy must be running)
