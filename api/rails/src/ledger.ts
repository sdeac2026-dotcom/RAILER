/** Durable ledger on node:sqlite (WAL). Every mutation is a transaction; the
 *  audit chain is hash-chained over stored rows (not an in-memory ring), so it
 *  survives restarts and can be verified offline with tools/audit_verify.py. */
import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";

export type AuditKind =
  | "account.created"
  | "account.credited"
  | "transfer.created"
  | "transfer.settled"
  | "transfer.failed"
  | "kyc.granted"
  | "onramp.quote"
  | "onramp.initiated"
  | "onramp.settled"
  | "onramp.failed"
  | "x402.settled";

export interface Account {
  id: string;
  label: string;
  kyc_tier: number; // 0 = none, 1 = individual, 2 = institutional
  balance_micro: bigint;
  created_at: string;
}

export interface Transfer {
  id: string;
  from_account: string;
  to_account: string;
  amount_micro: bigint;
  memo: string;
  state: "pending" | "settled" | "failed";
  onchain_tx: string | null;
  idempotency_key: string | null;
  created_at: string;
  updated_at: string;
}

export interface OnRampOrder {
  id: string;
  account_id: string;
  provider: "mpesa" | "paystack" | "stripe";
  fiat: string;
  fiat_amount: string;
  usdc_micro: bigint;
  rate: string;
  state: "initiated" | "settled" | "failed";
  provider_ref: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditRow {
  seq: number;
  ts: string;
  kind: AuditKind;
  payload_json: string;
  prev_hash: string;
  hash: string;
}

const SCHEMA = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  kyc_tier INTEGER NOT NULL DEFAULT 0,
  balance_micro TEXT NOT NULL,          -- u128 as decimal string (JS-safe bigint)
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS transfers (
  id TEXT PRIMARY KEY,
  from_account TEXT NOT NULL REFERENCES accounts(id),
  to_account TEXT NOT NULL REFERENCES accounts(id),
  amount_micro TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL CHECK (state IN ('pending','settled','failed')),
  onchain_tx TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS onramp_orders (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  provider TEXT NOT NULL CHECK (provider IN ('mpesa','paystack','stripe')),
  fiat TEXT NOT NULL,
  fiat_amount TEXT NOT NULL,
  usdc_micro TEXT NOT NULL,
  rate TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('initiated','settled','failed')),
  provider_ref TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_chain (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS idempotency (
  key TEXT PRIMARY KEY,
  transfer_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_transfers_state ON transfers(state);
CREATE INDEX IF NOT EXISTS idx_onramp_account ON onramp_orders(account_id);
`;

function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export class Ledger {
  private readonly db: DatabaseSync;

  constructor(databasePath: string) {
    this.db = new DatabaseSync(databasePath);
    this.db.exec(SCHEMA);
  }

  /** Shared handle for co-resident modules (partner registry) in the same file. */
  rawDb(): DatabaseSync {
    return this.db;
  }

  close(): void {
    this.db.close();
  }

  /** Append one hash-chained audit row. Must be called inside the same
   *  transaction as the mutation it describes. */
  private audit(kind: AuditKind, payload: Record<string, unknown>): void {
    const head = this.db
      .prepare("SELECT hash FROM audit_chain ORDER BY seq DESC LIMIT 1")
      .get() as { hash: string } | undefined;
    const prev = head ? head.hash : "0".repeat(64);
    const ts = new Date().toISOString();
    const pj = JSON.stringify(payload);
    const hash = sha256(`${prev}|${ts}|${kind}|${pj}`);
    this.db
      .prepare("INSERT INTO audit_chain (ts, kind, payload_json, prev_hash, hash) VALUES (?, ?, ?, ?, ?)")
      .run(ts, kind, pj, prev, hash);
  }

  chainHead(): { seq: number; hash: string } {
    const row = this.db
      .prepare("SELECT seq, hash FROM audit_chain ORDER BY seq DESC LIMIT 1")
      .get() as { seq: number; hash: string } | undefined;
    return row ? { seq: row.seq, hash: row.hash } : { seq: 0, hash: "0".repeat(64) };
  }

  auditPage(limit: number, offset: number): AuditRow[] {
    return this.db
      .prepare("SELECT * FROM audit_chain ORDER BY seq DESC LIMIT ? OFFSET ?")
      .all(limit, offset) as unknown as AuditRow[];
  }

  createAccount(label: string, kycTier = 0): Account {
    if (label.length === 0 || label.length > 64) throw new LedgerError("BAD_LABEL");
    const id = `acct_${randomUUID().slice(0, 8)}${randomUUID().slice(0, 4)}`;
    const now = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("INSERT INTO accounts (id, label, kyc_tier, balance_micro, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, label, kycTier, "0", now);
      this.audit("account.created", { id, label, kyc_tier: kycTier });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.getAccount(id);
  }

  getAccount(id: string): Account {
    const row = this.db.prepare("SELECT * FROM accounts WHERE id = ?").get(id) as
      | { id: string; label: string; kyc_tier: number; balance_micro: string; created_at: string }
      | undefined;
    if (!row) throw new LedgerError("NOT_FOUND", `account ${id}`);
    return { ...row, balance_micro: BigInt(row.balance_micro) };
  }

  listAccounts(): Account[] {
    const rows = this.db.prepare("SELECT * FROM accounts ORDER BY created_at").all() as Array<{
      id: string; label: string; kyc_tier: number; balance_micro: string; created_at: string;
    }>;
    return rows.map((r) => ({ ...r, balance_micro: BigInt(r.balance_micro) }));
  }

  grantKyc(accountId: string, tier: 1 | 2): void {
    this.db.exec("BEGIN");
    try {
      const cur = this.getAccount(accountId);
      if (cur.kyc_tier >= tier) throw new LedgerError("BAD_KYC", "tier not an upgrade");
      this.db.prepare("UPDATE accounts SET kyc_tier = ? WHERE id = ?").run(tier, accountId);
      this.audit("kyc.granted", { id: accountId, tier });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** On-ramp credit: exactly-once per provider reference. */
  creditOnRamp(accountId: string, amountMicro: bigint, orderId: string): void {
    if (amountMicro <= 0n) throw new LedgerError("BAD_AMOUNT");
    this.db.exec("BEGIN");
    try {
      const s = this.db
        .prepare("UPDATE onramp_orders SET state = 'settled', updated_at = ? WHERE id = ? AND state = 'initiated'")
        .run(new Date().toISOString(), orderId);
      if (s.changes !== 1) throw new LedgerError("BAD_STATE", `order ${orderId} not initiated`);
      const acct = this.getAccount(accountId);
      this.db
        .prepare("UPDATE accounts SET balance_micro = ? WHERE id = ?")
        .run((acct.balance_micro + amountMicro).toString(), accountId);
      this.audit("account.credited", { id: accountId, amount_micro: amountMicro.toString(), order: orderId });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  createTransfer(
    from: string,
    to: string,
    amountMicro: bigint,
    memo: string,
    idempotencyKey: string | null,
  ): Transfer {
    if (amountMicro <= 0n) throw new LedgerError("BAD_AMOUNT");
    const id = `xf_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      if (idempotencyKey) {
        const prev = this.db
          .prepare("SELECT transfer_id FROM idempotency WHERE key = ?")
          .get(idempotencyKey) as { transfer_id: string } | undefined;
        if (prev) {
          this.db.exec("ROLLBACK");
          return this.getTransfer(prev.transfer_id);
        }
      }
      const fromAcct = this.getAccount(from); // throws NOT_FOUND
      const toAcct = this.getAccount(to);
      if (fromAcct.balance_micro < amountMicro) throw new LedgerError("INSUFFICIENT_FUNDS");
      this.db
        .prepare(
          "INSERT INTO transfers (id, from_account, to_account, amount_micro, memo, state, onchain_tx, idempotency_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', NULL, ?, ?, ?)",
        )
        .run(id, from, to, amountMicro.toString(), memo ?? "", idempotencyKey, now, now);
      this.db
        .prepare("UPDATE accounts SET balance_micro = ? WHERE id = ?")
        .run((fromAcct.balance_micro - amountMicro).toString(), from);
      this.db
        .prepare("UPDATE accounts SET balance_micro = ? WHERE id = ?")
        .run((toAcct.balance_micro + amountMicro).toString(), to);
      if (idempotencyKey) {
        this.db.prepare("INSERT INTO idempotency (key, transfer_id) VALUES (?, ?)").run(idempotencyKey, id);
      }
      this.audit("transfer.created", { id, from, to, amount_micro: amountMicro.toString() });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.getTransfer(id);
  }

  settleTransfer(id: string, onchainTx: string): Transfer {
    this.db.exec("BEGIN");
    try {
      const t = this.getTransfer(id);
      if (t.state !== "pending") throw new LedgerError("BAD_STATE", `transfer ${id} is ${t.state}`);
      this.db
        .prepare("UPDATE transfers SET state = 'settled', onchain_tx = ?, updated_at = ? WHERE id = ?")
        .run(onchainTx, new Date().toISOString(), id);
      this.audit("transfer.settled", { id, onchain_tx: onchainTx });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.getTransfer(id);
  }

  failTransfer(id: string, reason: string): Transfer {
    this.db.exec("BEGIN");
    try {
      const t = this.getTransfer(id);
      if (t.state !== "pending") throw new LedgerError("BAD_STATE", `transfer ${id} is ${t.state}`);
      const from = this.getAccount(t.from_account);
      const to = this.getAccount(t.to_account);
      this.db
        .prepare("UPDATE transfers SET state = 'failed', updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), id);
      this.db.prepare("UPDATE accounts SET balance_micro = ? WHERE id = ?").run((from.balance_micro + t.amount_micro).toString(), t.from_account);
      this.db.prepare("UPDATE accounts SET balance_micro = ? WHERE id = ?").run((to.balance_micro - t.amount_micro).toString(), t.to_account);
      this.audit("transfer.failed", { id, reason });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.getTransfer(id);
  }

  getTransfer(id: string): Transfer {
    const row = this.db.prepare("SELECT * FROM transfers WHERE id = ?").get(id) as
      | {
          id: string; from_account: string; to_account: string; amount_micro: string;
          memo: string; state: "pending" | "settled" | "failed"; onchain_tx: string | null;
          idempotency_key: string | null; created_at: string; updated_at: string;
        }
      | undefined;
    if (!row) throw new LedgerError("NOT_FOUND", `transfer ${id}`);
    return { ...row, amount_micro: BigInt(row.amount_micro) };
  }

  listTransfers(state?: string): Transfer[] {
    const rows = (state
      ? this.db.prepare("SELECT * FROM transfers WHERE state = ? ORDER BY created_at").all(state)
      : this.db.prepare("SELECT * FROM transfers ORDER BY created_at").all()) as Array<{
      id: string; from_account: string; to_account: string; amount_micro: string;
      memo: string; state: "pending" | "settled" | "failed"; onchain_tx: string | null;
      idempotency_key: string | null; created_at: string; updated_at: string;
    }>;
    return rows.map((r) => ({ ...r, amount_micro: BigInt(r.amount_micro) }));
  }

  createOnRampOrder(order: {
    account_id: string; provider: "mpesa" | "paystack" | "stripe";
    fiat: string; fiat_amount: string; usdc_micro: bigint; rate: string;
  }): OnRampOrder {
    const id = `onr_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = new Date().toISOString();
    this.db.exec("BEGIN");
    try {
      this.getAccount(order.account_id); // existence check
      this.db
        .prepare(
          "INSERT INTO onramp_orders (id, account_id, provider, fiat, fiat_amount, usdc_micro, rate, state, provider_ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'initiated', NULL, ?, ?)",
        )
        .run(id, order.account_id, order.provider, order.fiat, order.fiat_amount, order.usdc_micro.toString(), order.rate, now, now);
      this.audit("onramp.initiated", { id, account: order.account_id, provider: order.provider, fiat: order.fiat, fiat_amount: order.fiat_amount, usdc_micro: order.usdc_micro.toString() });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.getOnRampOrder(id);
  }

  getOnRampOrder(id: string): OnRampOrder {
    const row = this.db.prepare("SELECT * FROM onramp_orders WHERE id = ?").get(id) as
      | {
          id: string; account_id: string; provider: "mpesa" | "paystack" | "stripe";
          fiat: string; fiat_amount: string; usdc_micro: string; rate: string;
          state: "initiated" | "settled" | "failed"; provider_ref: string | null;
          created_at: string; updated_at: string;
        }
      | undefined;
    if (!row) throw new LedgerError("NOT_FOUND", `order ${id}`);
    return { ...row, usdc_micro: BigInt(row.usdc_micro) };
  }

  failOnRampOrder(id: string, reason: string): OnRampOrder {
    this.db.exec("BEGIN");
    try {
      const o = this.getOnRampOrder(id);
      if (o.state !== "initiated") throw new LedgerError("BAD_STATE", `order ${id} is ${o.state}`);
      this.db.prepare("UPDATE onramp_orders SET state = 'failed', updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
      this.audit("onramp.failed", { id, reason });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    return this.getOnRampOrder(id);
  }

  /** Record a settled x402 payment (facilitator callback). */
  recordX402Settlement(p: { payer: string; account_id: string; amount_micro: bigint; tx_hash: string }): void {
    this.db.exec("BEGIN");
    try {
      const acct = this.getAccount(p.account_id);
      this.db
        .prepare("UPDATE accounts SET balance_micro = ? WHERE id = ?")
        .run((acct.balance_micro + p.amount_micro).toString(), p.account_id);
      this.audit("x402.settled", { payer: p.payer, account: p.account_id, amount_micro: p.amount_micro.toString(), tx: p.tx_hash });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
}

export class LedgerError extends Error {
  constructor(public readonly code: string, public readonly detail?: string) {
    super(`${code}${detail ? `: ${detail}` : ""}`);
    this.name = "LedgerError";
  }
}
