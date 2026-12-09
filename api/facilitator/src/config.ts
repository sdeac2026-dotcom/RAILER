/** Strict facilitator config. Unlike the demo build, there is no silent
 *  "verify-only" fallback: if settlement cannot happen, the service refuses
 *  to start. Settling real payments with verification alone would be a lie. */
export interface FacilitatorConfig {
  port: number;
  arcRpcUrl: string;
  usdcAddress: `0x${string}`;
  payToAddress: `0x${string}`;
  facilitatorKey: `0x${string}`;
  /** Price of the paid endpoint, in 6-decimal base units. */
  priceMicro: string;
  resourcePath: string;
}

const HEX40 = /^0x[0-9a-fA-F]{40}$/;
const HEX64 = /^0x[0-9a-fA-F]{64}$/;

export class ConfigError extends Error {
  constructor(public readonly problems: string[]) {
    super(`invalid facilitator configuration:\n  - ${problems.join("\n  - ")}`);
    this.name = "ConfigError";
  }
}

export function loadFacilitatorConfig(env: NodeJS.ProcessEnv = process.env): FacilitatorConfig {
  const problems: string[] = [];

  const port = Number(env["PORT"] ?? "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push(`PORT invalid: ${env["PORT"]}`);

  const arcRpcUrl = env["ARC_RPC_URL"] ?? "";
  if (!/^https?:\/\//.test(arcRpcUrl)) problems.push("ARC_RPC_URL is required (e.g. https://rpc.mainnet.arc.io)");

  const usdc = env["USDC_ADDRESS"] ?? "";
  if (!HEX40.test(usdc)) problems.push(`USDC_ADDRESS must be a 0x address (got ${JSON.stringify(usdc)})`);

  const payTo = env["PAY_TO"] ?? "";
  if (!HEX40.test(payTo)) problems.push(`PAY_TO must be a 0x address (got ${JSON.stringify(payTo)})`);

  const key = env["FACILITATOR_KEY"] ?? "";
  if (!HEX64.test(key)) {
    problems.push("FACILITATOR_KEY is required — settlement requires a funded hot wallet (0x + 64 hex chars). No verify-only mode exists.");
  }

  const priceMicro = env["PRICE_MICRO"] ?? "500000";
  if (!/^\d+$/.test(priceMicro) || BigInt(priceMicro) <= 0n) problems.push(`PRICE_MICRO must be positive integer base units (got ${priceMicro})`);

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    port,
    arcRpcUrl,
    usdcAddress: usdc as `0x${string}`,
    payToAddress: payTo as `0x${string}`,
    facilitatorKey: key as `0x${string}`,
    priceMicro,
    resourcePath: env["RESOURCE_PATH"] ?? "/v1/data/paid",
  };
}
