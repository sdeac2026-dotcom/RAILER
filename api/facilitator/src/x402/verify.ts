import type { PublicClient, Transport, Chain } from "viem";
import type { Address } from "viem";
import { ARC_CHAIN_ID, PAYMENT_TYPES, type PaymentPayload, type PaymentRequirements, type SignedPayment } from "./types.js";

export type VerifyResult =
  | { ok: true; signer: Address; nonce: string; amount: string; payload: PaymentPayload }
  | { ok: false; reason: string };

export function decodePayment(header: string): SignedPayment | null {
  try {
    const normalized = header.replace(/-/g, "+").replace(/_/g, "/");
    const json = Buffer.from(normalized, "base64").toString("utf8");
    const parsed = JSON.parse(json) as SignedPayment;
    if (parsed?.payload && parsed?.signature) return parsed;
    return null;
  } catch {
    return null;
  }
}

export type VerifyClient = PublicClient<Transport, Chain | undefined, undefined>;

export async function verifyPayment(
  publicClient: VerifyClient,
  header: string,
  reqs: PaymentRequirements,
): Promise<VerifyResult> {
  const sp = decodePayment(header);
  if (!sp) return { ok: false, reason: "malformed X-PAYMENT header" };
  const p = sp.payload;
  if (p.scheme !== "exact") return { ok: false, reason: "unsupported scheme" };
  if (BigInt(p.network) !== ARC_CHAIN_ID) return { ok: false, reason: "wrong chain" };
  if (p.asset.toLowerCase() !== reqs.asset.toLowerCase()) return { ok: false, reason: "wrong asset" };
  if (p.payTo.toLowerCase() !== reqs.payTo.toLowerCase()) return { ok: false, reason: "wrong payee" };
  if (BigInt(p.amount) < BigInt(reqs.maxAmountRequired)) return { ok: false, reason: "underpaid" };
  if (p.expiration * 1000 < Date.now()) return { ok: false, reason: "payment expired" };

  const domain = {
    name: "x402",
    version: "1",
    chainId: ARC_CHAIN_ID,
    verifyingContract: p.payTo,
  };
  const valid = await publicClient.verifyTypedData({
    address: p.signer,
    domain,
    types: PAYMENT_TYPES,
    primaryType: "Payment",
    message: {
      x402Version: BigInt(p.x402Version),
      scheme: p.scheme,
      network: BigInt(p.network),
      payTo: p.payTo,
      asset: p.asset,
      amount: BigInt(p.amount),
      memo: p.memo ?? "",
      expiration: BigInt(p.expiration),
      signer: p.signer,
      nonce: p.nonce,
    },
    signature: sp.signature,
  });
  if (!valid) return { ok: false, reason: "bad signature" };
  return { ok: true, signer: p.signer, nonce: p.nonce, amount: p.amount, payload: p };
}
