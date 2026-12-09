/** Facilitator tests (node:test). The signature test runs against a local
 *  anvil (chain 5042) when ARC_TEST_RPC is set, proving EIP-712 verification
 *  end-to-end. Other tests are offline logic. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadFacilitatorConfig, ConfigError } from "../src/config.js";
import { decodePayment, verifyPayment } from "../src/x402/verify.js";
import { buildApp } from "../src/server.js";
import { TTLStore } from "../src/store.js";
import type { PaymentPayload, PaymentRequirements, SignedPayment } from "../src/x402/types.js";
import { createPublicClient, http as httpTransport } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { ARC_CHAIN_ID, PAYMENT_TYPES, arcChain } from "../src/x402/types.js";

const RPC = process.env["ARC_TEST_RPC"] ?? "";
const PAYER_KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"; // anvil #1
const USDC = "0x3600000000000000000000000000000000000000" as `0x${string}`;
const PAY_TO = "0x1111111111111111111111111111111111111111" as `0x${string}`;

const REQS: PaymentRequirements = {
  scheme: "exact",
  network: "5042",
  maxAmountRequired: "500000",
  asset: USDC,
  payTo: PAY_TO,
  description: "test",
  mimeType: "application/json",
  maxDeliveryAttempts: 1,
  resourceUrl: "http://x/v1/data/paid",
};

function base64url(s: string): string {
  return Buffer.from(s, "utf8").toString("base64url");
}

async function makeSignedPayment(overrides: Partial<PaymentPayload> = {}): Promise<string> {
  const payer = privateKeyToAccount(PAYER_KEY);
  const payload: PaymentPayload = {
    x402Version: 1,
    scheme: "exact",
    network: "5042",
    payTo: PAY_TO,
    asset: USDC,
    amount: "500000",
    expiration: Math.floor(Date.now() / 1000) + 600,
    signer: payer.address,
    nonce: `n${Math.random().toString(36).slice(2)}`,
    ...overrides,
  };
  const domain = { name: "x402", version: "1", chainId: ARC_CHAIN_ID, verifyingContract: payload.payTo };
  const signature = await payer.signTypedData({
    domain,
    types: PAYMENT_TYPES,
    primaryType: "Payment",
    message: {
      x402Version: BigInt(payload.x402Version),
      scheme: payload.scheme,
      network: BigInt(payload.network),
      payTo: payload.payTo,
      asset: payload.asset,
      amount: BigInt(payload.amount),
      memo: "",
      expiration: BigInt(payload.expiration),
      signer: payload.signer,
      nonce: payload.nonce,
    },
  });
  const sp: SignedPayment = { payload, signature };
  return base64url(JSON.stringify(sp));
}

// ---------- config ----------

test("config: refuses to start without FACILITATOR_KEY (no verify-only mode)", () => {
  assert.throws(
    () => loadFacilitatorConfig({ ARC_RPC_URL: "https://rpc.mainnet.arc.io", USDC_ADDRESS: USDC, PAY_TO: PAY_TO }),
    (e: unknown) => e instanceof ConfigError && e.problems.some((p) => p.includes("FACILITATOR_KEY")),
  );
});

test("config: full env parses", () => {
  const cfg = loadFacilitatorConfig({
    ARC_RPC_URL: "https://rpc.mainnet.arc.io",
    USDC_ADDRESS: USDC,
    PAY_TO: PAY_TO,
    FACILITATOR_KEY: "0x" + "a".repeat(64),
  });
  assert.equal(cfg.priceMicro, "500000");
});

// ---------- store ----------

test("TTLStore: replay detection", async () => {
  const s = new TTLStore(1000, 200, 100);
  assert.equal(s.seen("a"), false);
  assert.equal(s.seen("a"), true); // replay
  assert.equal(s.seen("b"), false);
  s.close();
});

// ---------- decode ----------

test("decodePayment: roundtrip and garbage rejection", () => {
  const sp: SignedPayment = {
    payload: {
      x402Version: 1, scheme: "exact", network: "5042", payTo: PAY_TO, asset: USDC,
      amount: "1", expiration: 1, signer: PAY_TO, nonce: "x",
    },
    signature: "0x00",
  };
  const enc = base64url(JSON.stringify(sp));
  const dec = decodePayment(enc);
  assert.ok(dec);
  assert.equal(dec!.payload.nonce, "x");
  assert.equal(decodePayment("!!!not-base64!!!"), null);
  assert.equal(decodePayment(base64url("nope")), null);
});

// ---------- verify (E2E on anvil when available) ----------

test("verify: full EIP-712 verification end-to-end on anvil", { skip: RPC === "" }, async () => {
  const client = createPublicClient({ chain: arcChain(RPC), transport: httpTransport(RPC) });
  const good = await makeSignedPayment();
  const ok = await verifyPayment(client, good, REQS);
  assert.ok(ok.ok, `should verify: ${ok.ok ? "" : ok.reason}`);
  if (ok.ok) {
    assert.equal(ok.signer.toLowerCase(), privateKeyToAccount(PAYER_KEY).address.toLowerCase());
  }

  // A real attack: take a valid signed payment, modify the payload AFTER
  // signing (nonce swap), keep the original signature. Must fail.
  {
    const sp: SignedPayment = {
      payload: {
        x402Version: 1, scheme: "exact", network: "5042", payTo: PAY_TO, asset: USDC,
        amount: "500000", expiration: Math.floor(Date.now() / 1000) + 600,
        signer: privateKeyToAccount(PAYER_KEY).address, nonce: "original-nonce",
      },
      signature: "0xdeadbeef", // replaced with a REAL signature below
    };
    // sign the original payload properly
    const payer = privateKeyToAccount(PAYER_KEY);
    sp.signature = await payer.signTypedData({
      domain: { name: "x402", version: "1", chainId: ARC_CHAIN_ID, verifyingContract: sp.payload.payTo },
      types: PAYMENT_TYPES,
      primaryType: "Payment",
      message: {
        x402Version: 1n, scheme: "exact", network: 5042n, payTo: sp.payload.payTo,
        asset: sp.payload.asset, amount: 500000n, memo: "",
        expiration: BigInt(sp.payload.expiration), signer: sp.payload.signer, nonce: sp.payload.nonce,
      },
    });
    // tamper: keep signature, swap the nonce
    const forged: SignedPayment = { payload: { ...sp.payload, nonce: "forged-nonce" }, signature: sp.signature };
    const bad = await verifyPayment(client, base64url(JSON.stringify(forged)), REQS);
    assert.ok(!bad.ok && bad.reason === "bad signature", `expected bad signature, got ${JSON.stringify(bad)}`);
  }

  const wrongChain = await makeSignedPayment({ network: "5042002" });
  const wc = await verifyPayment(client, wrongChain, REQS);
  assert.ok(!wc.ok && wc.reason === "wrong chain", `expected wrong chain, got ${JSON.stringify(wc)}`);

  const expired = await makeSignedPayment({ expiration: Math.floor(Date.now() / 1000) - 10 });
  const ex = await verifyPayment(client, expired, REQS);
  assert.ok(!ex.ok && ex.reason === "payment expired", `expected expired, got ${JSON.stringify(ex)}`);

  const underpaid = await makeSignedPayment({ amount: "100000" });
  const un = await verifyPayment(client, underpaid, REQS);
  assert.ok(!un.ok && un.reason === "underpaid", `expected underpaid, got ${JSON.stringify(un)}`);
});

// ---------- app-level 402 flow ----------

interface MockRes { status: number; body: string; writeHead(c: number): void; end(s?: string): void; }

function mockReq(method: string, path: string, headers: Record<string, string> = {}): IncomingMessage {
  const req = Readable.from([]) as unknown as IncomingMessage & { method: string; url: string; headers: Record<string, string> };
  req.method = method; req.url = path; req.headers = headers;
  return req;
}

function mockRes(): MockRes & ServerResponse {
  const r: MockRes = { status: 0, body: "", writeHead(c) { r.status = c; }, end(s = "") { r.body = s; } };
  return r as unknown as MockRes & ServerResponse;
}

function testCfg() {
  return loadFacilitatorConfig({
    ARC_RPC_URL: RPC || "http://127.0.0.1:8545",
    USDC_ADDRESS: USDC,
    PAY_TO: PAY_TO,
    FACILITATOR_KEY: "0x" + "a".repeat(64),
  });
}

test("app: 402 with requirements when no payment header", async () => {
  const cfg = testCfg();
  const app = buildApp({
    cfg,
    settle: async () => { throw new Error("should not settle"); },
    verify: verifyPayment,
    publicClient: null as never,
    nonces: new TTLStore(1000, 200, 100),
  });
  const res = mockRes();
  app(mockReq("GET", "/v1/data/paid"), res);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(res.status, 402);
  const b = JSON.parse(res.body) as { requirements: PaymentRequirements };
  assert.equal(b.requirements.maxAmountRequired, "500000");
  assert.equal(b.requirements.network, "5042");
});

test("app: replayed nonce -> 409 even with valid signature", { skip: RPC === "" }, async () => {
  const client = createPublicClient({ chain: arcChain(RPC), transport: httpTransport(RPC) });
  const header = await makeSignedPayment();
  const nonces = new TTLStore(60_000, 1000, 100);
  const app = buildApp({
    cfg: testCfg(),
    settle: async () => ({ txHash: "0xabc", blockNumber: 1n, status: "success" as const }),
    verify: verifyPayment,
    publicClient: client,
    nonces,
  });
  const r1 = mockRes();
  app(mockReq("GET", "/v1/data/paid", { "x-payment": header }), r1);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(r1.status, 200);
  const r2 = mockRes();
  app(mockReq("GET", "/v1/data/paid", { "x-payment": header }), r2);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(r2.status, 409);
});

test("app: settlement failure -> 502, never reported settled", async () => {
  const client = null as never;
  const header = await makeSignedPayment();
  const app = buildApp({
    cfg: testCfg(),
    settle: async () => { throw new Error("rpc down"); },
    verify: async () => ({ ok: true as const, signer: PAY_TO, nonce: "n1", amount: "500000", payload: null as never }),
    publicClient: client,
    nonces: new TTLStore(60_000, 1000, 100),
  });
  const res = mockRes();
  app(mockReq("GET", "/v1/data/paid", { "x-payment": header }), res);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(res.status, 502);
  const b = JSON.parse(res.body) as { error: string };
  assert.equal(b.error, "settlement_failed");
});
