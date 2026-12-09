import { createWalletClient, erc20Abi, http, privateKeyToAccount } from "viem";
import type { Address } from "viem";
import { arcChain } from "./types.js";
import type { PaymentPayload } from "./types.js";

export type Settler = (p: PaymentPayload) => Promise<`0x${string}`>;

/** Pull-model settlement: the payer must have granted the facilitator an
 *  ERC-20 allowance. The key comes from FACILITATOR_KEY and lives only in the
 *  environment — never in the repo, never in chat, never in logs.
 *  Returns null when no key is configured (verify-only mode). */
export function makeSettler(
  rpcUrl: string,
  usdc: Address,
  facilitatorKey: string | undefined,
): Settler | null {
  if (!facilitatorKey || !facilitatorKey.startsWith("0x") || facilitatorKey.length !== 66) {
    return null;
  }
  const account = privateKeyToAccount(facilitatorKey as `0x${string}`);
  const wallet = createWalletClient({
    account,
    chain: arcChain(rpcUrl),
    transport: http(rpcUrl),
  });
  return async (p: PaymentPayload): Promise<`0x${string}`> => {
    return wallet.writeContract({
      address: usdc,
      abi: erc20Abi,
      functionName: "transferFrom",
      args: [p.signer, p.payTo, BigInt(p.amount)],
    });
  };
}
