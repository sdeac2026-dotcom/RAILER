/** Crypto helpers for the M-Pesa adapter, isolated for testability.
 *  Node's Buffer handles base64; timestamps match Daraja's yyyyMMddHHmmss. */
export function createBase64(s: string): string {
  return Buffer.from(s, "utf8").toString("base64");
}

export function darajaTimestamp(d = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}` +
    `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
  );
}
