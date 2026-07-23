#!/bin/bash
echo ""
echo " ╔═══════════════════════════════════════╗"
echo " ║   IndiGo Canary Live Dashboard        ║"
echo " ╚═══════════════════════════════════════╝"
echo ""

# Check Node.js
if ! command -v node &>/dev/null; then
  echo " ERROR: Node.js not found."
  echo " Install from: https://nodejs.org (LTS version)"
  exit 1
fi
echo " Node.js: $(node --version)"
echo ""

# Install deps if missing
if [ ! -d "proxy/node_modules" ]; then
  echo " Installing dependencies (first time only)..."
  cd proxy && npm install --silent && cd ..
  echo " Done."
  echo ""
fi

# Open dashboard after 3 seconds
(sleep 3 && open dashboard/index.html 2>/dev/null || xdg-open dashboard/index.html 2>/dev/null) &

echo " Starting proxy on http://localhost:4000 ..."
echo " Dashboard will open in 3 seconds."
echo ""
echo " KEEP THIS TERMINAL OPEN."
echo " Press Ctrl+C to stop."
echo " ─────────────────────────────────────────"
echo ""

cd proxy && node src/server.js
