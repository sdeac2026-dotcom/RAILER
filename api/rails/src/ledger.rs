use std::collections::{HashMap, VecDeque};

use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

/// Bounded audit history — the ring never grows past MAX_HISTORY entries,
/// so memory stays flat no matter how long the service runs.
pub const MAX_HISTORY: usize = 10_000;

#[derive(Clone, Serialize)]
pub struct Account {
    pub id: String,
    pub label: String,
    pub balance_micro: u128,
}

#[derive(Clone, Serialize)]
pub struct TransferRecord {
    pub id: String,
    pub from: String,
    pub to: String,
    pub amount_micro: u128,
    pub memo: String,
    pub state: String,
    pub onchain_tx: Option<String>,
}

pub struct Ledger {
    accounts: HashMap<String, Account>,
    transfers: HashMap<String, TransferRecord>,
    order: VecDeque<String>, // insertion order, bounded
    idempotency: HashMap<String, String>,
    pub seq: u64,
    pub total_events: u64,
    chain_head: [u8; 32],
    history: VecDeque<Value>,
}

impl Ledger {
    pub fn new() -> Self {
        Ledger {
            accounts: HashMap::new(),
            transfers: HashMap::new(),
            order: VecDeque::new(),
            idempotency: HashMap::new(),
            seq: 0,
            total_events: 0,
            chain_head: [0u8; 32],
            history: VecDeque::new(),
        }
    }

    /// Append a hash-chained entry: sha256(prev ‖ seq ‖ kind ‖ payload).
    fn append(&mut self, kind: &str, payload: &Value) {
        self.seq += 1;
        self.total_events += 1;
        let mut buf = Vec::with_capacity(160);
        buf.extend_from_slice(&self.chain_head);
        buf.extend_from_slice(&self.seq.to_le_bytes());
        buf.extend_from_slice(kind.as_bytes());
        buf.extend_from_slice(payload.to_string().as_bytes());
        self.chain_head = Sha256::digest(&buf).into();
        self.history.push_back(json!({
            "seq": self.seq,
            "kind": kind,
            "payload": payload,
            "hash": hex::encode(self.chain_head),
        }));
        if self.history.len() > MAX_HISTORY {
            self.history.pop_front();
        }
    }

    pub fn create_account(&mut self, label: &str) -> Result<Account, String> {
        if label.trim().is_empty() {
            return Err("label required".into());
        }
        let id = format!("acct_{:08x}", self.seq + 1);
        let acct = Account { id: id.clone(), label: label.to_string(), balance_micro: 0 };
        self.accounts.insert(id.clone(), acct.clone());
        self.append("account.created", &json!({ "id": id, "label": label }));
        Ok(acct)
    }

    pub fn list_accounts(&self) -> Vec<Account> {
        self.accounts.values().cloned().collect()
    }

    pub fn get_account(&self, id: &str) -> Result<Account, String> {
        self.accounts
            .get(id)
            .cloned()
            .ok_or_else(|| format!("account {id} not found"))
    }

    pub fn credit(&mut self, id: &str, amount_micro: u128) -> Result<Account, String> {
        if amount_micro == 0 {
            return Err("amount must be positive".into());
        }
        let acct = self
            .accounts
            .get_mut(id)
            .ok_or_else(|| format!("account {id} not found"))?;
        acct.balance_micro += amount_micro;
        let out = acct.clone();
        self.append("account.credit", &json!({ "id": id, "amount_micro": amount_micro }));
        Ok(out)
    }

    pub fn transfer(
        &mut self,
        from: &str,
        to: &str,
        amount_micro: u128,
        memo: &str,
        idem: Option<String>,
    ) -> Result<TransferRecord, String> {
        if let Some(key) = &idem {
            if let Some(existing) = self.idempotency.get(key) {
                if let Some(rec) = self.transfers.get(existing) {
                    return Ok(rec.clone()); // idempotent replay
                }
            }
        }
        if amount_micro == 0 {
            return Err("amount must be positive".into());
        }
        if from == to {
            return Err("self transfer".into());
        }
        let src = self
            .accounts
            .get_mut(from)
            .ok_or_else(|| format!("account {from} not found"))?;
        if src.balance_micro < amount_micro {
            return Err("insufficient balance".into());
        }
        src.balance_micro -= amount_micro;
        self.accounts
            .get_mut(to)
            .ok_or_else(|| format!("account {to} not found"))?
            .balance_micro += amount_micro;

        let id = format!("tx_{:08x}", self.seq + 1);
        let rec = TransferRecord {
            id: id.clone(),
            from: from.into(),
            to: to.into(),
            amount_micro,
            memo: memo.into(),
            state: "booked".into(),
            onchain_tx: None,
        };
        self.transfers.insert(id.clone(), rec.clone());
        self.order.push_back(id.clone());
        if self.order.len() > MAX_HISTORY {
            if let Some(old) = self.order.pop_front() {
                self.transfers.remove(&old); // bounded storage
            }
        }
        if let Some(key) = idem {
            self.idempotency.insert(key, id.clone());
        }
        self.append(
            "transfer.booked",
            &json!({ "id": id, "from": from, "to": to, "amount_micro": amount_micro, "memo": memo }),
        );
        Ok(rec)
    }

    pub fn get_transfer(&self, id: &str) -> Result<TransferRecord, String> {
        self.transfers
            .get(id)
            .cloned()
            .ok_or_else(|| format!("transfer {id} not found"))
    }

    pub fn list_transfers(&self) -> Vec<TransferRecord> {
        self.order
            .iter()
            .filter_map(|id| self.transfers.get(id).cloned())
            .collect()
    }

    pub fn settle(&mut self, id: &str, onchain_tx: &str) -> Result<TransferRecord, String> {
        if onchain_tx.len() < 10 {
            return Err("onchain_tx must be a transaction hash".into());
        }
        let rec = self
            .transfers
            .get_mut(id)
            .ok_or_else(|| format!("transfer {id} not found"))?;
        if rec.onchain_tx.is_some() {
            return Err("already anchored".into());
        }
        rec.onchain_tx = Some(onchain_tx.to_string());
        rec.state = "anchored".into();
        let out = rec.clone();
        self.append("transfer.anchored", &json!({ "id": id, "onchain_tx": onchain_tx }));
        Ok(out)
    }

    pub fn attestation(&mut self, subject: &str, data_hash: &str, uri: &str) -> (u64, String) {
        self.append(
            "attestation",
            &json!({ "subject": subject, "data_hash": data_hash, "uri": uri }),
        );
        (self.seq, hex::encode(self.chain_head))
    }

    pub fn audit_head(&self) -> Value {
        json!({
            "seq": self.seq,
            "total_events": self.total_events,
            "head": hex::encode(self.chain_head),
            "history_len": self.history.len(),
        })
    }
}
