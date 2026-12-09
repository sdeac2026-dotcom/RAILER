/** TTLStore: bounded, self-cleaning idempotency store for payment nonces.
 *  Memory discipline: the sweeper timer is unref()'d so it never keeps the
 *  process alive, and the map is hard-capped — it can never grow unbounded. */
export class TTLStore {
  private map = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private ttlMs = 60_000,
    sweepMs = 15_000,
    private max = 10_000,
  ) {
    const t = setInterval(() => this.sweep(), sweepMs);
    t.unref?.();
    this.timer = t;
  }

  /** Returns true if the key was already seen (i.e. a replay). */
  seen(key: string): boolean {
    const now = Date.now();
    const exp = this.map.get(key);
    if (exp !== undefined && exp > now) return true;
    if (this.map.size >= this.max) {
      this.sweep();
      if (this.map.size >= this.max) this.map.clear(); // hard cap, never unbounded
    }
    this.map.set(key, now + this.ttlMs);
    return false;
  }

  sweep(): void {
    const now = Date.now();
    for (const [k, exp] of this.map) {
      if (exp <= now) this.map.delete(k);
    }
  }

  close(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.map.clear();
  }
}
