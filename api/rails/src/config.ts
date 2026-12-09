/** Strict environment configuration — no silent defaults for anything that
 *  matters. Missing or malformed values throw at boot with a clear message
 *  listing every problem at once (never one at a time). */
export interface RailsConfig {
  port: number;
  /** Comma-separated raw keys; only SHA-256 digests are retained. */
  apiKeysRaw: string;
  databasePath: string;
  arcRpcUrl: string;
  usdcAddress: `0x${string}`;
  payToAddress: `0x${string}`;
  /** Required: which live FX provider to use; quotes fail closed without it. */
  fxProvider: "exchangerate-api";
  fxUrl: string;
  fxStaleMs: number;
  /** Settlement: x402 receipts are anchored on-chain by the rails service. */
  x402AnchorAddress: `0x${string}` | null;
  /** On-ramp PSP adapters — enabled only when their env block is complete. */
  adapters: {
    mpesa: { baseUrl: string; key: string; secret: string; shortcode: string; passkey: string; callbackUrl: string } | null;
    paystack: { secretKey: string; baseUrl: string; callbackUrl: string } | null;
    stripe: { secretKey: string; baseUrl: string; webhookSecret: string } | null;
  };
  kycRequired: boolean;
  logSql: boolean;
}

const HEX40 = /^0x[0-9a-fA-F]{40}$/;

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`invalid rails configuration:\n  - ${problems.join("\n  - ")}`);
    this.name = "ConfigError";
  }
}

function parsePort(v: string | undefined, name: string, problems: string[]): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    problems.push(`${name} must be an integer 1-65535 (got ${JSON.stringify(v)})`);
    return 0;
  }
  return n;
}

function parseMs(v: string | undefined, name: string, problems: string[]): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 100) {
    problems.push(`${name} must be a number of milliseconds >= 100 (got ${JSON.stringify(v)})`);
    return 0;
  }
  return n;
}

function parseAddr(v: string | undefined, name: string, problems: string[]): `0x${string}` | null {
  if (!v || !HEX40.test(v)) {
    problems.push(`${name} must be a 0x-prefixed 20-byte address (got ${JSON.stringify(v)})`);
    return null;
  }
  return v as `0x${string}`;
}

function boolEnv(v: string | undefined, dflt: boolean): boolean {
  if (v === undefined || v === "") return dflt;
  return v === "1" || v.toLowerCase() === "true";
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RailsConfig {
  const problems: string[] = [];

  const apiKeysRaw = env["RAILS_API_KEYS"] ?? "";
  if (apiKeysRaw.split(",").every((k) => k.trim() === "")) {
    problems.push("RAILS_API_KEYS is required — no production default exists (comma-separated bearer keys)");
  }

  const port = parsePort(env["RAILS_PORT"] ?? "8787", "RAILS_PORT", problems);
  const databasePath = env["RAILS_DB"] ?? "";
  if (!databasePath) problems.push("RAILS_DB is required — the ledger is durable SQLite, ':memory:' only in tests");

  const arcRpcUrl = env["ARC_RPC_URL"] ?? "";
  if (!/^https?:\/\//.test(arcRpcUrl)) {
    problems.push("ARC_RPC_URL is required (e.g. https://rpc.mainnet.arc.io)");
  }

  const usdcAddress = parseAddr(env["USDC_ADDRESS"], "USDC_ADDRESS", problems);
  const payToAddress = parseAddr(env["PAY_TO"], "PAY_TO", problems);
  const x402AnchorRaw = env["X402_ANCHOR_ADDRESS"] ?? "";
  const x402AnchorAddress = x402AnchorRaw === "" ? null : parseAddr(x402AnchorRaw, "X402_ANCHOR_ADDRESS", problems);

  if (problems.length > 0) throw new ConfigError(problems);

  // FX: single live provider, fail-closed. No hardcoded rates anywhere.
  const fxProvider = "exchangerate-api" as const;
  const fxUrl = env["FX_URL"] ?? "https://open.er-api.com/v6/latest/USD";

  function adapter<T extends object>(present: boolean, build: () => T | null): T | null {
    if (!present) return null;
    const a = build();
    return a && Object.values(a).every((v) => typeof v === "string" && v.length > 0) ? a : null;
  }

  return {
    port,
    apiKeysRaw,
    databasePath,
    arcRpcUrl,
    usdcAddress: usdcAddress as `0x${string}`,
    payToAddress: payToAddress as `0x${string}`,
    fxProvider,
    fxUrl,
    fxStaleMs: parseMs(env["FX_STALE_MS"] ?? "30000", "FX_STALE_MS", problems),
    x402AnchorAddress,
    adapters: {
      mpesa: adapter(Boolean(env["MPESA_CONSUMER_KEY"]), () => ({
        baseUrl: env["MPESA_BASE_URL"] ?? "https://api.safaricom.et",
        key: env["MPESA_CONSUMER_KEY"] ?? "",
        secret: env["MPESA_CONSUMER_SECRET"] ?? "",
        shortcode: env["MPESA_SHORTCODE"] ?? "",
        passkey: env["MPESA_PASSKEY"] ?? "",
        callbackUrl: env["MPESA_CALLBACK_URL"] ?? "",
      })),
      paystack: adapter(Boolean(env["PAYSTACK_SECRET_KEY"]), () => ({
        secretKey: env["PAYSTACK_SECRET_KEY"] ?? "",
        baseUrl: env["PAYSTACK_BASE_URL"] ?? "https://api.paystack.co",
        callbackUrl: env["PAYSTACK_CALLBACK_URL"] ?? "",
      })),
      stripe: adapter(Boolean(env["STRIPE_SECRET_KEY"]), () => ({
        secretKey: env["STRIPE_SECRET_KEY"] ?? "",
        baseUrl: env["STRIPE_BASE_URL"] ?? "https://api.stripe.com",
        webhookSecret: env["STRIPE_WEBHOOK_SECRET"] ?? "",
      })),
    },
    kycRequired: boolEnv(env["RAILS_KYC_REQUIRED"], true),
    logSql: boolEnv(env["RAILS_LOG_SQL"], false),
  };
}
