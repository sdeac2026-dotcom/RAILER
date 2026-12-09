use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::RwLock;

use crate::auth::Auth;
use crate::error::ApiError;
use crate::ledger::Ledger;

pub struct AppState {
    pub ledger: RwLock<Ledger>,
    pub auth: Auth,
}

pub fn router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/v1/accounts", post(create_account).get(list_accounts))
        .route("/v1/accounts/:id", get(get_account))
        .route("/v1/accounts/:id/credit", post(credit_account))
        .route("/v1/transfers", post(create_transfer).get(list_transfers))
        .route("/v1/transfers/:id", get(get_transfer))
        .route("/v1/transfers/:id/settle", post(settle_transfer))
        .route("/v1/audit/head", get(audit_head))
        .route("/v1/attestations", post(create_attestation))
        .route("/v1/onramp/quote", get(onramp_quote))
        .with_state(state)
}

async fn health() -> Json<Value> {
    Json(json!({ "ok": true, "service": "railer-rails", "chain": "arc-5042" }))
}

fn require_auth(state: &AppState, headers: &HeaderMap) -> Result<(), ApiError> {
    let token = headers
        .get("authorization")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "));
    if state.auth.verify(token) {
        Ok(())
    } else {
        Err(ApiError::Unauthorized)
    }
}

#[derive(Deserialize)]
struct CreateAccount {
    label: String,
}

async fn create_account(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<CreateAccount>,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    let acct = state
        .ledger
        .write()
        .await
        .create_account(&body.label)
        .map_err(ApiError::BadRequest)?;
    Ok(Json(json!(acct)))
}

async fn list_accounts(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    let accounts = state.ledger.read().await.list_accounts();
    Ok(Json(json!({ "accounts": accounts })))
}

async fn get_account(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    let acct = state
        .ledger
        .read()
        .await
        .get_account(&id)
        .map_err(ApiError::NotFound)?;
    Ok(Json(json!(acct)))
}

#[derive(Deserialize)]
struct Credit {
    amount_micro: u128,
}

async fn credit_account(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Credit>,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    if body.amount_micro == 0 {
        return Err(ApiError::BadRequest("amount must be positive".into()));
    }
    let acct = state
        .ledger
        .write()
        .await
        .credit(&id, body.amount_micro)
        .map_err(|e| match e.contains("not found") {
            true => ApiError::NotFound(e),
            false => ApiError::BadRequest(e),
        })?;
    Ok(Json(json!(acct)))
}

#[derive(Deserialize)]
struct CreateTransfer {
    from: String,
    to: String,
    amount_micro: u128,
    #[serde(default)]
    memo: String,
}

async fn create_transfer(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<CreateTransfer>,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    let idem = headers
        .get("idempotency-key")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let rec = state
        .ledger
        .write()
        .await
        .transfer(&body.from, &body.to, body.amount_micro, &body.memo, idem)
        .map_err(|e| match e.as_str() {
            "amount must be positive" | "self transfer" => ApiError::BadRequest(e),
            "insufficient balance" => ApiError::Conflict(e),
            other if other.contains("not found") => ApiError::NotFound(e),
            _ => ApiError::BadRequest(e),
        })?;
    Ok(Json(json!(rec)))
}

async fn list_transfers(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    let transfers = state.ledger.read().await.list_transfers();
    Ok(Json(json!({ "transfers": transfers })))
}

async fn get_transfer(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    let rec = state
        .ledger
        .read()
        .await
        .get_transfer(&id)
        .map_err(ApiError::NotFound)?;
    Ok(Json(json!(rec)))
}

#[derive(Deserialize)]
struct Settle {
    onchain_tx: String,
}

async fn settle_transfer(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<Settle>,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    let rec = state
        .ledger
        .write()
        .await
        .settle(&id, &body.onchain_tx)
        .map_err(|e| match e.as_str() {
            "already anchored" => ApiError::Conflict(e),
            other if other.contains("not found") => ApiError::NotFound(e),
            _ => ApiError::BadRequest(e),
        })?;
    Ok(Json(json!(rec)))
}

async fn audit_head(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    Ok(Json(state.ledger.read().await.audit_head()))
}

#[derive(Deserialize)]
struct Attest {
    subject: String,
    data_hash: String,
    #[serde(default)]
    uri: String,
}

async fn create_attestation(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<Attest>,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    if body.subject.trim().is_empty() || body.data_hash.trim().is_empty() {
        return Err(ApiError::BadRequest("subject and data_hash required".into()));
    }
    let (seq, hash) = state
        .ledger
        .write()
        .await
        .attestation(&body.subject, &body.data_hash, &body.uri);
    Ok(Json(json!({ "seq": seq, "audit_hash": hash })))
}

#[derive(Deserialize)]
struct OnrampQuery {
    fiat: Option<String>,
    amount: String,
}

async fn onramp_quote(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<OnrampQuery>,
) -> Result<Json<Value>, ApiError> {
    require_auth(&state, &headers)?;
    let fiat = q.fiat.unwrap_or_else(|| "USD".into()).to_uppercase();
    let rate: f64 = match fiat.as_str() {
        "KES" => 129.0,
        "NGN" => 1550.0,
        "EUR" => 0.92,
        "USD" => 1.0,
        other => return Err(ApiError::BadRequest(format!("unsupported fiat {other}"))),
    };
    let amount: f64 = q
        .amount
        .parse()
        .map_err(|_| ApiError::BadRequest("bad amount".into()))?;
    if amount <= 0.0 {
        return Err(ApiError::BadRequest("amount must be positive".into()));
    }
    let fee_pct = 0.01;
    let usdc = amount / rate * (1.0 - fee_pct);
    let usdc_micro = (usdc * 1e6).round() as u128;
    Ok(Json(json!({
        "fiat": fiat,
        "amount": amount,
        "rate": rate,
        "fee_pct": fee_pct,
        "usdc": (usdc_micro as f64) / 1e6,
        "usdc_micro": usdc_micro,
    })))
}
