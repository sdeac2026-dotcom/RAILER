/** RAILER x402 facilitator — HTTP 402 payments on Arc Mainnet (chain 5042).
 *  Fail-closed: no valid config, no start; no settlement receipt, no "settled". */
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createPublicClient, http as httpTransport } from "viem";
import { loadFacilitatorConfig } from "./config.js";
import { arcChain, type PaymentRequirements } from "./x402/types.js";
import { verifyPayment, type VerifyClient } from "./x402/verify.js";
import { Settler } from "./x402/settle.js";
import { TTLStore } from "./store.js";

function send(res: ServerResponse, status: number, obj: unknown, headers: Record<string, string> = {}): void {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(body);
}


export interface FacilitatorDeps {
  cfg: ReturnType<typeof loadFacilitatorConfig>;
  settle: (p: import("./x402/types.js").PaymentPayload) => Promise<import("./x402/settle.js").SettlementReceipt>;
  verify: typeof verifyPayment;
  publicClient: ReturnType<typeof createPublicClient>;
  nonces: TTLStore;
}

export function buildApp(deps: FacilitatorDeps): (req: IncomingMessage, res: ServerResponse) => void {
  const { cfg, settle, verify, publicClient, nonces } = deps;
  const reqs: PaymentRequirements = {
    scheme: "exact",
    network: "5042",
    maxAmountRequired: cfg.priceMicro,
    asset: cfg.usdcAddress,
    payTo: cfg.payToAddress,
    description: "RAILER x402 paid API call",
    mimeType: "application/json",
    maxDeliveryAttempts: 1,
    resourceUrl: `http://127.0.0.1:${cfg.port}${cfg.resourcePath}`,
  };

  return (req, res) => {
    const url = (req.url ?? "/").split("?")[0] as string;
    void (async () => {
      if (req.method === "GET" && url === "/health") {
        send(res, 200, { ok: true, service: "railer-facilitator", chain: "arc-5042", mode: "settling" });
        return;
      }
      if (req.method === "GET" && url === cfg.resourcePath) {
        const header = req.headers["x-payment"];
        if (typeof header !== "string" || header.length === 0) {
          // Step 1 of the x402 flow: name the price.
          send(res, 402, { error: "payment_required", requirements: reqs }, {
            "X-PAYMENT-Requirements": JSON.stringify(reqs),
          });
          return;
        }
        const result = await verify(publicClient, header, reqs);
        if (!result.ok) {
          send(res, 400, { error: "invalid_payment", reason: result.reason });
          return;
        }
        if (nonces.seen(result.nonce)) {
          send(res, 409, { error: "nonce_replay" });
          return;
        }
        // Settle with receipt confirmation. Failure -> 502; never "settled" on hope.
        try {
          const receipt = await settle(result.payload);
          send(res, 200, {
            data: { service: "railer", chain: "arc-5042", paid: true, rows: 42 },
            settlement: {
              amount: result.amount,
              payer: result.signer,
              tx: receipt.txHash,
              block: receipt.blockNumber.toString(),
              status: "settled",
            },
          });
        } catch (err) {
          send(res, 502, { error: "settlement_failed", reason: err instanceof Error ? err.message : String(err) });
        }
        return;
      }
      if (req.method === "GET" && url === "/") {
        send(res, 200, {
          service: "railer-facilitator",
          endpoints: ["GET /health", `GET ${cfg.resourcePath} (x402 protected)`],
          docs: "docs/X402.md",
        });
        return;
      }
      send(res, 404, { error: "not_found" });
    })().catch((e) => send(res, 500, { error: "internal", reason: e instanceof Error ? e.message : String(e) }));
  };
}

/** Startup self-check: chain id must be Arc, USDC must report 6 decimals. */
export async function selfCheck(cfg: ReturnType<typeof loadFacilitatorConfig>, settler: Settler): Promise<void> {
  const client = createPublicClient({ chain: arcChain(cfg.arcRpcUrl), transport: httpTransport(cfg.arcRpcUrl) }) as unknown as VerifyClient;
  const problems: string[] = [];
  try {
    const chainId = await client.getChainId();
    if (chainId !== 5042 && chainId !== 5042002) problems.push(`chain id ${chainId} is not Arc (5042/5042002)`);
  } catch (e) {
    problems.push(`RPC unreachable: ${e instanceof Error ? e.message : "unknown"}`);
  }
  try {
    const d = await settler.usdcDecimals();
    if (d !== 6) problems.push(`USDC reports ${d} decimals, expected 6`);
  } catch {
    problems.push("cannot read USDC decimals — check USDC_ADDRESS and RPC");
  }
  if (problems.length > 0) throw new Error(`facilitator self-check failed:\n  - ${problems.join("\n  - ")}`);
}

export function main(): void {
  const cfg = loadFacilitatorConfig(); // throws ConfigError if incomplete
  const settler = new Settler(cfg.arcRpcUrl, cfg.usdcAddress, cfg.facilitatorKey);
  const publicClient = createPublicClient({ chain: arcChain(cfg.arcRpcUrl), transport: httpTransport(cfg.arcRpcUrl) });
  const nonces = new TTLStore(60_000, 15_000, 10_000);
  const handler = buildApp({ cfg, settle: (p) => settler.settle(p), verify: verifyPayment, publicClient, nonces });

  void selfCheck(cfg, settler)
    .then(() => {
      const server = http.createServer(handler);
      server.listen(cfg.port, "0.0.0.0", () => {
        console.log(`railer-facilitator on http://0.0.0.0:${cfg.port} — rpc ${cfg.arcRpcUrl} — mode: settling (receipt-confirmed)`);
      });
      const shutdown = (): void => {
        nonces.close();
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 2000).unref();
      };
      process.on("SIGTERM", shutdown);
      process.on("SIGINT", shutdown);
    })
    .catch((e) => {
      console.error(String(e));
      process.exit(1);
    });
}

if (process.argv[1] && process.argv[1].endsWith("server.js")) {
  main();
}
