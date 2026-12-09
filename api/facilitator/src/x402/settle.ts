import { createWalletClient, createPublicClient, erc20Abi, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { Address } from "viem";
import { arcChain } from "./types.js";
import type { PaymentPayload } from "./types.js";

export interface SettlementReceipt {
  txHash: `0x${string}`;
  blockNumber: bigint;
  status: "success";
}

/** Pull-model settlement with hard confirmation: the ERC-20 transferFrom is
 *  broadcast AND awaited to a receipt. A payment is only reported settled when
 *  the receipt says success — never on broadcast alone. The facilitator key
 *  lives only in the environment. */
export class Settler {
  public readonly account: Address;
  private readonly wallet;
  private readonly publicClient;
  private readonly keyAccount: ReturnType<typeof privateKeyToAccount>;

  constructor(rpcUrl: string, private readonly usdc: Address, facilitatorKey: `0x${string}`) {
    this.keyAccount = privateKeyToAccount(facilitatorKey);
    this.account = this.keyAccount.address;
    const chain = arcChain(rpcUrl);
    this.wallet = createWalletClient({ account: this.keyAccount, chain, transport: http(rpcUrl) });
    this.publicClient = createPublicClient({ chain, transport: http(rpcUrl) });
  }

  async settle(p: PaymentPayload): Promise<SettlementReceipt> {
    const hash = (await this.wallet.writeContract({
      address: this.usdc,
      abi: erc20Abi,
      functionName: "transferFrom",
      args: [p.signer, p.payTo, BigInt(p.amount)],
      account: this.keyAccount,
      chain: arcChain(this.publicClient.chain?.rpcUrls.default.http[0] ?? ""),
    } as never)) as `0x${string}`;
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`settlement tx reverted: ${hash}`);
    }
    return { txHash: hash, blockNumber: receipt.blockNumber, status: "success" };
  }

  async allowanceOf(payer: Address): Promise<bigint> {
    return (await this.publicClient.readContract({
      address: this.usdc,
      abi: erc20Abi,
      functionName: "allowance",
      args: [payer, this.account],
    })) as bigint;
  }

  async usdcDecimals(): Promise<number> {
    return (await this.publicClient.readContract({
      address: this.usdc,
      abi: erc20Abi,
      functionName: "decimals",
      args: [],
    })) as number;
  }
}
