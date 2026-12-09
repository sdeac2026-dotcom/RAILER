/** Bearer API keys — SHA-256 digests only, constant-time comparison. */
import { createHash, timingSafeEqual } from "node:crypto";

export class Auth {
  private readonly digests: Array<Buffer> = [];

  constructor(apiKeysRaw: string) {
    for (const k of apiKeysRaw.split(",")) {
      const trimmed = k.trim();
      if (trimmed.length > 0) this.digests.push(createHash("sha256").update(trimmed).digest());
    }
  }

  verify(presented: string | undefined): boolean {
    if (!presented || this.digests.length === 0) return false;
    const d = createHash("sha256").update(presented).digest();
    for (const stored of this.digests) {
      if (stored.length === d.length && timingSafeEqual(stored, d)) return true;
    }
    return false;
  }
}
