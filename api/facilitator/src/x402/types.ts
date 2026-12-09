import { defineChain } from "viem";

/** Arc Mainnet (chain 5042). USDC is the native gas token: 18 decimals native,
 *  6 through the ERC-20 interface. See docs/ARC-INTEGRATION.md. */
export const ARC_CHAIN_ID = 5042n;

export function arcChain(rpcUrl: string) {
  return defineChain({
    id: 5042,
    name: "Arc",
    nativeCurrency: { decimals: 18, name: "USDC", symbol: "USDC" },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

export interface PaymentRequirements {
  scheme: "exact";
  network: string;
  maxAmountRequired: string;
  asset: `0x${string}`;
  payTo: `0x${string}`;
  description: string;
  mimeType: string;
  maxDeliveryAttempts: number;
  resourceUrl: string;
}

export interface PaymentPayload {
  x402Version: number;
  scheme: "exact";
  network: string;
  payTo: `0x${string}`;
  asset: `0x${string}`;
  amount: string;
  memo?: string;
  expiration: number;
  signer: `0x${string}`;
  nonce: string;
}

export interface SignedPayment {
  payload: PaymentPayload;
  signature: `0x${string}`;
}

export interface TypedDataField {
  name: string;
  type: string;
}

/** EIP-712 profile mirroring the public x402 spec (x402.org);
 *  RAILER's concrete choices are documented in docs/X402.md. */
export const PAYMENT_TYPES: {
  EIP712Domain: TypedDataField[];
  Payment: TypedDataField[];
} = {
  EIP712Domain: [
    { name: "name", type: "string" },
    { name: "version", type: "string" },
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ],
  Payment: [
    { name: "x402Version", type: "uint256" },
    { name: "scheme", type: "string" },
    { name: "network", type: "uint256" },
    { name: "payTo", type: "address" },
    { name: "asset", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "memo", type: "string" },
    { name: "expiration", type: "uint256" },
    { name: "signer", type: "address" },
    { name: "nonce", type: "string" },
  ],
};
