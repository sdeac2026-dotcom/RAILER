/** Arc chain client for on-chain settlement legs. Real viem calls against the
 *  configured RPC — no simulation. Every settlement waits for a receipt before
 *  the ledger marks a transfer settled. */
import { createWalletClient, createPublicClient, erc20Abi, http, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";

export interface ArcClientConfig {
  rpcUrl: string;
  usdcAddress: `0x${string}`;
  /** Hot-wallet key for settlement legs — env only. */
  settlementKey?: string | undefined;
}

export function arcChain(rpcUrl: string) {
  return defineChain({
    id: 5042,
    name: "Arc",
    nativeCurrency: { decimals: 18, name: "USDC", symbol: "USDC" },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

export class ArcClient {
  public readonly publicClient;
  private readonly wallet = null as ReturnType<typeof createWalletClient> | null;
  private readonly account = null as ReturnType<typeof privateKeyToAccount> | null;

  constructor(private readonly cfg: ArcClientConfig) {
    this.publicClient = createPublicClient({
      transport: http(cfg.rpcUrl),
    });
    if (cfg.settlementKey && /^0x[0-9a-fA-F]{64}$/.test(cfg.settlementKey)) {
      this.account = privateKeyToAccount(cfg.settlementKey as `0x${string}`);
      this.wallet = createWalletClient({
        account: this.account,
        transport: http(cfg.rpcUrl),
      });
    }
  }

  get settlementReady(): boolean {
    return this.wallet !== null;
  }

  async chainId(): Promise<number> {
    return (await this.publicClient.getChainId()) as number;
  }

  /** USDC (6-decimal ERC-20) transfer; resolves with the tx hash after the
   *  receipt confirms. Throws on failure — callers mark the transfer failed. */
  async settleUsdcTransfer(to: `0x${string}`, amountMicro: bigint): Promise<`0x${string}`> {
    if (!this.wallet || !this.account) {
      throw new ArcError("settlement key not configured (RAILS_SETTLEMENT_KEY)");
    }
    if (amountMicro <= 0n) throw new ArcError("BAD_AMOUNT");
    const hash = (await this.wallet.writeContract({
      address: this.cfg.usdcAddress,
      abi: erc20Abi,
      functionName: "transfer",
      account: this.account,
      args: [to, amountMicro],
      chain: arcChain(this.cfg.rpcUrl),
    } as never)) as `0x${string}`;
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new ArcError(`settlement tx reverted: ${hash}`);
    return hash;
  }

  /** ERC-20 allowance read (used by the startup self-check). */
  async allowance(owner: `0x${string}`, spender: `0x${string}`): Promise<bigint> {
    return (await this.publicClient.readContract({
      address: this.cfg.usdcAddress,
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, spender],
    })) as bigint;
  }

  async balanceOf(addr: `0x${string}`): Promise<bigint> {
    return (await this.publicClient.readContract({
      address: this.cfg.usdcAddress,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [addr],
    })) as bigint;
  }

  async usdcDecimals(): Promise<number> {
    return (await this.publicClient.readContract({
      address: this.cfg.usdcAddress,
      abi: erc20Abi,
      functionName: "decimals",
      args: [],
    })) as number;
  }

  async usdcSymbol(): Promise<string> {
    return (await this.publicClient.readContract({
      address: this.cfg.usdcAddress,
      abi: erc20Abi,
      functionName: "symbol",
      args: [],
    })) as string;
  }
}

export class ArcError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = "ArcError";
  }
}
