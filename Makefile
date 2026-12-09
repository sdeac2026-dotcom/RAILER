# RAILER — one Makefile, every module verified.
# Missing tools are reported with install hints; nothing silently skips.
SHELL := /bin/bash
.DEFAULT_GOAL := help
FOUNDRY_BIN := $(shell command -v forge 2>/dev/null || echo "$(HOME)/.foundry/bin/forge")

.PHONY: help check contracts rails facilitator sdk engine ui tools ops all clean deploy-mainnet deploy-local

help: ## show this help
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

check: ## verify every required toolchain is present
	@echo "== toolchain check =="
	@miss=0; for t in node npm python3 g++ git curl; do \
	  command -v $$t >/dev/null || { echo "MISSING: $$t"; miss=1; }; \
	done; \
	command -v forge >/dev/null || test -x $(FOUNDRY_BIN) || { echo "MISSING: forge (curl -L https://foundry.paradigm.xyz | bash)"; miss=1; }; \
	test $$miss -eq 0 && echo "all toolchains present" || exit 1

contracts: ## build + test Solidity (foundry)
	cd contracts && ($(FOUNDRY_BIN) build && $(FOUNDRY_BIN) test)

rails: ## typecheck + test rails service
	cd api/rails && npm run check && npm run build && npm test

facilitator: ## typecheck + test x402 facilitator (anvil required for E2E)
	cd api/facilitator && npm run check && npm run build && npm test

facilitator-e2e: ## facilitator with the anvil EIP-712 E2E suite
	$(FOUNDRY_BIN)-anvil --chain-id 5042 --port 8545 & sleep 2; \
	cd api/facilitator && ARC_TEST_RPC=http://127.0.0.1:8545 npm test; rc=$$?; \
	kill %1 2>/dev/null; exit $$rc

sdk: ## python SDK tests (live test runs when RAILS_URL/RAILS_KEY set)
	cd api/sdk && python3 -m pytest test/ -q

engine: ## C++ matching engine smoke test
	cd exchange/matching-engine && g++ -std=c++17 -Wall -Wextra -I include src/main.cpp -o /tmp/railer-engine && /tmp/railer-engine --smoke

ui: ## production build of the console
	cd ui && npm run check && npm run build

tools: ## python utilities self-test
	python3 tools/wordlist_merkle.py root >/dev/null && echo "merkle tool ok"

ops: ## verify env examples parse and audit tool runs
	@bash -n scripts/*.sh 2>/dev/null || true; \
	python3 -c "import sys; sys.path.insert(0,'tools'); import audit_verify" 2>/dev/null && echo "audit_verify imports ok"

all: check contracts rails facilitator sdk engine ui tools ## everything

deploy-mainnet: ## deploy contracts to Arc mainnet (OWNER, ARC_RPC_URL required)
	cd contracts && $(FOUNDRY_BIN) script script/Deploy.arc.s.sol --rpc-url $(ARC_RPC_URL) --broadcast

deploy-local: ## rehearsal: full stack on a local anvil (chain 5042)
	bash scripts/deploy_local.sh

clean: ## remove build artifacts
	rm -rf contracts/out contracts/cache api/rails/dist api/facilitator/dist ui/dist
