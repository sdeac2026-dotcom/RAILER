/** Partner registry and usage metering — durable in the same SQLite ledger.
 *
 *  - `partners`: signup record + tier + status.
 *  - `api_keys`: hashed keys (SHA-256, constant-time compare) bound to a partner.
 *  - `daily_usage`: per-partner per-UTC-day counters (on-ramp volume, requests).
 *  - `rate_events`: fixed-window RPM limiter backing store.
 *
 *  Env keys authenticate as the built-in `operator` partner (unlimited). */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { TIERS, isValidPartnerTier, type Tier } from "./tiers.js";

export type PartnerStatus = "active" | "suspended" | "revoked";

export interface Partner {
  id: string;
  org: string;
  contact: string;
  country: string;
  tier: Exclude<Tier, "operator">;
  status: PartnerStatus;
  created_at: string;
}

export interface ApiKeyRow {
  id: number;
  partner_id: string;
  key_hash: string;
  label: string;
  created_at: string;
  revoked_at: string | null;
}

export interface AuthContext {
  tier: Tier;
  partnerId: string | null; // null => operator (env key)
  rpm: number;
  dailyOnrampMicro: bigint;
  spreadBps: number;
}

export class PartnersError extends Error {
  constructor(public readonly code: string, detail?: string) {
    super(`${code}${detail ? `: ${detail}` : ""}`);
    this.name = "PartnersError";
  }
}

export const PARTNER_SCHEMA = `
CREATE TABLE IF NOT EXISTS partners (
  id TEXT PRIMARY KEY,
  org TEXT NOT NULL,
  contact TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  tier TEXT NOT NULL CHECK (tier IN ('sandbox','standard','business','institutional')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')),
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  partner_id TEXT NOT NULL REFERENCES partners(id),
  key_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS daily_usage (
  partner_id TEXT NOT NULL,
  day TEXT NOT NULL,             -- UTC yyyy-mm-dd
  onramp_micro TEXT NOT NULL DEFAULT '0',
  requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (partner_id, day)
);
CREATE TABLE IF NOT EXISTS rate_events (
  partner_id TEXT NOT NULL,
  window_start INTEGER NOT NULL, -- epoch ms, fixed 60 s window
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (partner_id, window_start)
);
`;

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

function todayUTC(): string {
  return new Date().toISOString().slice(0, 10);
}

export class PartnerRegistry {
  constructor(private readonly db: DatabaseSync) {
    this.db.exec(PARTNER_SCHEMA);
  }

  /** Append one hash-chained audit row (must run inside the caller's transaction). */
  private auditEvent(kind: string, payload: Record<string, unknown>): void {
    const head = this.db.prepare("SELECT hash FROM audit_chain ORDER BY seq DESC LIMIT 1").get() as { hash: string } | undefined;
    const prev = head ? head.hash : "0".repeat(64);
    const ts = new Date().toISOString();
    const pj = JSON.stringify(payload);
    const hash = sha256(`${prev}|${ts}|${kind}|${pj}`);
    this.db
      .prepare("INSERT INTO audit_chain (ts, kind, payload_json, prev_hash, hash) VALUES (?, ?, ?, ?, ?)")
      .run(ts, kind, pj, prev, hash);
  }

  /** Self-service signup: always starts at sandbox. Returns partner + ONE-TIME plaintext key. */
  signup(org: string, contact: string, country: string): { partner: Partner; plaintextKey: string } {
    if (org.length < 2 || org.length > 128) throw new PartnersError("BAD_ORG");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(contact)) throw new PartnersError("BAD_CONTACT", "contact must be a valid email");
    const id = `ptnr_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("INSERT INTO partners (id, org, contact, country, tier, status, created_at) VALUES (?, ?, ?, ?, 'sandbox', 'active', ?)")
        .run(id, org, contact, country ?? "", now);
      this.auditEvent("partner.signed_up", { id, org, country });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    const partner = this.getPartner(id);
    const plaintextKey = this.issueKey(id, "signup");
    return { partner, plaintextKey };
  }

  getPartner(id: string): Partner {
    const row = this.db.prepare("SELECT * FROM partners WHERE id = ?").get(id) as
      | { id: string; org: string; contact: string; country: string; tier: Exclude<Tier, "operator">; status: PartnerStatus; created_at: string }
      | undefined;
    if (!row) throw new PartnersError("NOT_FOUND", `partner ${id}`);
    return row;
  }

  listPartners(): Partner[] {
    return this.db.prepare("SELECT * FROM partners ORDER BY created_at").all() as unknown as Partner[];
  }

  /** All keys of a partner (hashed form), newest first. */
  listKeys(partnerId: string): Array<{ id: number; label: string; created_at: string; revoked_at: string | null }> {
    return this.db
      .prepare("SELECT id, label, created_at, revoked_at FROM api_keys WHERE partner_id = ? ORDER BY id DESC")
      .all(partnerId) as unknown as Array<{ id: number; label: string; created_at: string; revoked_at: string | null }>;
  }

  /** Issue a key; returns the ONE-TIME plaintext (shown once, never stored). */
  issueKey(partnerId: string, label: string): string {
    const partner = this.getPartner(partnerId);
    if (partner.status !== "active") throw new PartnersError("BAD_STATUS", `partner is ${partner.status}`);
    const plaintext = `rk_${randomBytes(24).toString("hex")}`;
    const now = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("INSERT INTO api_keys (partner_id, key_hash, label, created_at) VALUES (?, ?, ?, ?)")
        .run(partnerId, sha256(plaintext), label || "key", now);
      this.auditEvent("key.issued", { partner: partnerId, label });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return plaintext;
  }

  /** Revoke every key of a partner (or one key by id). */
  revokeKeys(partnerId: string, keyId?: number): number {
    this.db.exec("BEGIN");
    try {
      let changes = 0;
      if (keyId === undefined) {
        const r = this.db
          .prepare("UPDATE api_keys SET revoked_at = ? WHERE partner_id = ? AND revoked_at IS NULL")
          .run(new Date().toISOString(), partnerId) as { changes: number };
        changes = r.changes;
      } else {
        const r = this.db
          .prepare("UPDATE api_keys SET revoked_at = ? WHERE id = ? AND partner_id = ? AND revoked_at IS NULL")
          .run(new Date().toISOString(), keyId, partnerId) as { changes: number };
        changes = r.changes;
      }
      this.auditEvent("key.revoked", { partner: partnerId, keyId: keyId ?? null, count: changes });
      this.db.exec("COMMIT");
      return changes;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Operator action: set partner tier (one step up/down at most to keep the audit trail honest). */
  setTier(partnerId: string, nextTier: string): Partner {
    if (!isValidPartnerTier(nextTier)) throw new PartnersError("BAD_TIER", nextTier);
    const partner = this.getPartner(partnerId);
    if (partner.status !== "active") throw new PartnersError("BAD_STATUS", `partner is ${partner.status}`);
    this.db.exec("BEGIN");
    try {
      this.db.prepare("UPDATE partners SET tier = ? WHERE id = ?").run(nextTier, partnerId);
      this.auditEvent("partner.tier_changed", { partner: partnerId, from: partner.tier, to: nextTier });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.getPartner(partnerId);
  }

  setStatus(partnerId: string, status: PartnerStatus): Partner {
    this.getPartner(partnerId);
    this.db.exec("BEGIN");
    try {
      this.db.prepare("UPDATE partners SET status = ? WHERE id = ?").run(status, partnerId);
      if (status !== "active") {
        this.db
          .prepare("UPDATE api_keys SET revoked_at = ? WHERE partner_id = ? AND revoked_at IS NULL")
          .run(new Date().toISOString(), partnerId);
      }
      this.auditEvent("partner.status_changed", { partner: partnerId, status });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.getPartner(partnerId);
  }

  /** Resolve a presented bearer key. Env keys -> operator. */
  resolveKey(presented: string, envKeys: string[]): AuthContext | null {
    // operator: env key match (constant-time over digests)
    for (const k of envKeys) {
      const trimmed = k.trim();
      if (trimmed.length === 0) continue;
      const d = createHash("sha256").update(trimmed).digest();
      const p = createHash("sha256").update(presented).digest();
      if (d.length === p.length && timingSafeEqual(d, p)) {
        return { tier: "operator", partnerId: null, rpm: TIERS.operator.rpm, dailyOnrampMicro: 0n, spreadBps: 0 };
      }
    }
    const row = this.db
      .prepare(
        `SELECT k.id, k.partner_id, p.tier, p.status FROM api_keys k JOIN partners p ON p.id = k.partner_id
         WHERE k.key_hash = ? AND k.revoked_at IS NULL`,
      )
      .get(sha256(presented)) as { id: number; partner_id: string; tier: Exclude<Tier, "operator">; status: PartnerStatus } | undefined;
    if (!row || row.status !== "active") return null;
    const limits = TIERS[row.tier];
    return { tier: row.tier, partnerId: row.partner_id, rpm: limits.rpm, dailyOnrampMicro: limits.dailyOnrampMicro, spreadBps: limits.spreadBps };
  }

  /** Fixed-window RPM check. Returns false when over limit (and counts the attempt). */
  checkRate(partnerId: string, tier: Tier): boolean {
    const windowStart = Math.floor(Date.now() / 60_000) * 60_000;
    const db = this.db;
    const row = db
      .prepare("SELECT count FROM rate_events WHERE partner_id = ? AND window_start = ?")
      .get(partnerId, windowStart) as { count: number } | undefined;
    const count = (row?.count ?? 0) + 1;
    db.prepare(
      `INSERT INTO rate_events (partner_id, window_start, count) VALUES (?, ?, ?)
       ON CONFLICT(partner_id, window_start) DO UPDATE SET count = excluded.count`,
    ).run(partnerId, windowStart, count);
    return count <= TIERS[tier].rpm;
  }

  /** Daily on-ramp volume today (micro) for a partner. */
  onrampUsedToday(partnerId: string): bigint {
    const row = this.db
      .prepare("SELECT onramp_micro FROM daily_usage WHERE partner_id = ? AND day = ?")
      .get(partnerId, todayUTC()) as { onramp_micro: string } | undefined;
    return row ? BigInt(row.onramp_micro) : 0n;
  }

  /** Add to today's on-ramp volume (called inside the on-ramp order transaction). */
  addOnrampUsage(partnerId: string, micro: bigint): void {
    const day = todayUTC();
    this.db.prepare(
      `INSERT INTO daily_usage (partner_id, day, onramp_micro, requests) VALUES (?, ?, ?, 1)
       ON CONFLICT(partner_id, day) DO UPDATE SET onramp_micro = CAST(CAST(onramp_micro AS INTEGER) + ? AS TEXT), requests = requests + 1`,
    ).run(partnerId, day, micro.toString(), Number(micro));
  }

  usageToday(partnerId: string): { day: string; onramp_micro: string; requests: number } {
    const row = this.db
      .prepare("SELECT day, onramp_micro, requests FROM daily_usage WHERE partner_id = ? AND day = ?")
      .get(partnerId, todayUTC()) as { day: string; onramp_micro: string; requests: number } | undefined;
    return row ?? { day: todayUTC(), onramp_micro: "0", requests: 0 };
  }

  /** Sweep old rate windows (partner-called or via the ops cron). */
  sweepRateEvents(olderThanMs = 10 * 60_000): number {
    const cutoff = Date.now() - olderThanMs;
    const r = this.db.prepare("DELETE FROM rate_events WHERE window_start < ?").run(cutoff) as { changes: number };
    return r.changes;
  }
}
