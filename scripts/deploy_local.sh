#!/usr/bin/env bash
# Rehearsal deployment: full RAILER contract stack on a local anvil at chain 5042.
# Proves the deployment path end-to-end without touching mainnet.
set -euo pipefail
cd "$(dirname "$0")/.."

ANVIL_PORT="${ANVIL_PORT:-8545}"
KEY="0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" # anvil account #0
RPC="http://127.0.0.1:${ANVIL_PORT}"

command -v anvil >/dev/null || { echo "anvil not found — install Foundry first"; exit 1; }

echo "== starting anvil (chain 5042) on :${ANVIL_PORT} =="
anvil --chain-id 5042 --port "${ANVIL_PORT}" >/tmp/railer-anvil.log 2>&1 &
ANVIL_PID=$!
trap 'kill ${ANVIL_PID} 2>/dev/null || true' EXIT
sleep 2

if ! curl -s -m 3 -X POST -H 'Content-Type: application/json' \
     -d '{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}' \
     "${RPC}" | grep -q "0x13b2"; then
  echo "anvil did not come up with chain 5042"; exit 1
fi

echo "== broadcasting rehearsal deployment =="
(cd contracts && forge script script/DeployRehearsal.s.sol \
   --rpc-url "${RPC}" --private-key "${KEY}" --broadcast) | grep -E "Script ran|Error|error" || true

echo "== scanning deployed addresses =="
python3 scripts/scan_deploys.py "${RPC}"

echo
echo "rehearsal complete — contracts above are live on the local chain ${RPC}"
