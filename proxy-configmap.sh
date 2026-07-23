#!/bin/bash
# Run this script to create the ConfigMap from source files.
# Run from the repo root (indigo-live/).

set -e

NAMESPACE=skyplus-prod

echo "Creating canary-proxy-src ConfigMap in namespace $NAMESPACE..."

oc create configmap canary-proxy-src \
  --namespace="$NAMESPACE" \
  --from-file=proxy/package.json \
  --from-file=proxy/src/server.js \
  --from-file=proxy/src/aggregator.js \
  --from-file=proxy/src/clients/akamai.js \
  --from-file=proxy/src/clients/azure.js \
  --from-file=proxy/src/clients/threescale.js \
  --from-file=proxy/src/clients/ocp.js \
  --from-file=proxy/src/clients/navitaire.js \
  --dry-run=client -o yaml | oc apply -f -

echo "Done. ConfigMap applied."
echo ""
echo "Next: apply the deployment"
echo "  oc apply -f k8s/proxy-deployment.yaml"
