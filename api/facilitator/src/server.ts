import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createPublicClient, http as httpTransport } from "viem";
import { arcChain, type PaymentRequirements } from "./x402/types.js";
import { verifyPayment } from "./x402/verify.js";
import { makeSettler } from "./x402/settle.js";
import { TTLStore } from "./store.js";

const RPC = process.env.ARC_RPC_URL ?? "https://rpc.mainnet.arc.io";
const USDC = (process.env.USDC_ADDRESS ?? "0x0000000000000000000000000000000000000000") as `0x${string}`;
const PAY_TO = (process.env.PAY_TO ?? USDC) as `0x${string}`;
const PORT = Number(process.env.PORT ?? 8080);
const PRICE = "500000"; // 0.50 USDC, 6-decimal base units

const chain = arcChain(RPC);
const publicClient = createPublicClient({ chain, transport: httpTransport(RPC) });
const settle = makeSettler(RPC, USDC, process.env.FACILITATOR_KEY);
const nonces = new TTLStore(60_000, 15_000, 10_000);

const requirements: PaymentRequirements = {
  scheme: "exact",
  network: "5042",
  maxAmountRequired: PRICE,
  asset: USDC,
  payTo: PAY_TO,
  description: "RAILER x402 paid API call",
  mimeType: "application/json",
  maxDeliveryAttempts: 1,
  resourceUrl: `http://127.0.0.1:${PORT}/v1/data/paid`,
};

function send(res: ServerResponse, status: number, obj: unknown, headers: Record<string, string> = {}): void {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(body);
}

async function paidResource(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const header = req.headers["x-payment"];
  if (typeof header !== "string" || header.length === 0) {
    // Step 1 of the x402 flow: name the price.
    send(res, 402, { error: "payment_required", requirements }, {
      "X-PAYMENT-Requirements": JSON.stringify(requirements),
    });
    return;
  }

  const result = await verifyPayment(publicClient, header, requirements);
  if (!result.ok) {
    send(res, 400, { error: "invalid_payment", reason: result.reason });
    return;
  }
  if (nonces.seen(result.nonce)) {
    send(res, 409, { error: "nonce_replay" });
    return;
  }

  let tx: `0x${string}` | null = null;
  if (settle !== null) {
    try {
      tx = await settle(result.payload);
    } catch (err) {
      send(res, 502, { error: "settlement_failed", reason: String(err) });
      return;
    }
  }

  send(res, 200, {
    data: { service: "railer", chain: "arc-5042", paid: true, rows: 42 },
    settlement: {
      amount: result.amount,
      payer: result.signer,
      tx: tx ?? "verify-only-mode",
      mode: tx ? "settled" : "verified",
    },
  });
}

const server = http.createServer((req, res) => {
  const url = (req.url ?? "/").split("?")[0] as string;
  if (req.method === "GET" && url === "/health") {
    send(res, 200, {
      ok: true,
      service: "railer-facilitator",
      chain: "arc-5042",
      mode: settle ? "settling" : "verify-only",
    });
  } else if (req.method === "GET" && url === "/v1/data/paid") {
    paidResource(req, res).catch((e) => send(res, 500, { error: "internal", reason: String(e) }));
  } else if (req.method === "GET" && url === "/") {
    send(res, 200, {
      service: "railer-facilitator",
      endpoints: ["GET /health", "GET /v1/data/paid (x402 protected)"],
      docs: "docs/X402.md",
    });
  } else {
    send(res, 404, { error: "not_found" });
  }
});

server.listen(PORT, () => {
  console.log(
    `railer-facilitator on http://127.0.0.1:${PORT} — rpc ${RPC} — mode: ${settle ? "settling" : "verify-only"}`,
  );
});

function shutdown(): void {
  nonces.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref?.();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
