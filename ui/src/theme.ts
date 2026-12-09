/** Theme and network constants. Yellow / gold / white / black / deep blue. */
export const PALETTE = {
  yellow: "#FFD60A",
  gold: "#D4AF37",
  white: "#FFFFFF",
  black: "#0A0A0C",
  deepBlue: "#0A1F44",
} as const;

export const CHAIN = {
  id: 5042,
  name: "Arc",
  rpc: "https://rpc.mainnet.arc.io",
  explorer: "https://explorer.arc.io",
  feePerTransferUsdc: 0.00042,
} as const;

export const DEMO = {
  poolUsdc: 248_350.12,
  stakedUsdc: 1_000_000,
  aprPct: 4.2,
} as const;
