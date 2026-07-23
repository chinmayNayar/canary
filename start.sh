#!/bin/bash
set -e
cd "$(dirname "$0")"

echo ""
echo " ╔═══════════════════════════════════════╗"
echo " ║   IndiGo Canary Live Dashboard        ║"
echo " ╚═══════════════════════════════════════╝"
echo ""

if ! command -v node &>/dev/null; then
  echo " ERROR: Node.js not found."
  echo " Install from: https://nodejs.org (LTS version)"
  exit 1
fi
echo " Node.js: $(node --version)"
echo ""

if [ ! -f "proxy/.env" ]; then
  if [ -f "proxy/.env.example" ]; then
    cp proxy/.env.example proxy/.env
    echo " Created proxy/.env from .env.example — fill in credentials, then re-run."
    echo ""
  else
    echo " ERROR: proxy/.env missing. Create it from proxy/.env.example"
    exit 1
  fi
fi

if [ ! -d "proxy/node_modules" ]; then
  echo " Installing dependencies (first time only)..."
  (cd proxy && npm install)
  echo " Done."
  echo ""
fi

# Open the dashboard served by the proxy (same origin as /api/live)
(sleep 2 && open "http://localhost:4000/" 2>/dev/null || xdg-open "http://localhost:4000/" 2>/dev/null) &

echo " Starting live proxy on http://localhost:4000 ..."
echo " Dashboard: http://localhost:4000/"
echo " API:       http://localhost:4000/api/live"
echo " Stream:    http://localhost:4000/api/stream"
echo ""
echo " KEEP THIS TERMINAL OPEN."
echo " Press Ctrl+C to stop."
echo " ─────────────────────────────────────────"
echo ""

cd proxy && node src/server.js
