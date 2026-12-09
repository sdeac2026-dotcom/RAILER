mod auth;
mod error;
mod ledger;
mod routes;

use std::sync::Arc;

use routes::AppState;

#[tokio::main]
async fn main() {
    let state = Arc::new(AppState {
        ledger: tokio::sync::RwLock::new(ledger::Ledger::new()),
        auth: auth::Auth::from_env(),
    });

    // Seed two demo accounts so the API is immediately usable.
    {
        let mut lg = state.ledger.write().await;
        let treasury = lg.create_account("treasury").expect("seed");
        let onramp = lg.create_account("onramp").expect("seed");
        lg.credit(&treasury.id, 1_000_000_000).expect("seed credit"); // 1,000 USDC
        println!("rails: seeded {} and {}", treasury.id, onramp.id);
    }

    let app = routes::router(state.clone());
    let listener = tokio::net::TcpListener::bind("0.0.0.0:8787")
        .await
        .expect("bind 8787");
    println!("railer-rails listening on http://0.0.0.0:8787 (chain arc-5042)");

    // Graceful shutdown: stop accepting, drain in-flight requests, exit.
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            tokio::signal::ctrl_c().await.expect("ctrl_c");
            println!("rails: shutting down");
        })
        .await
        .expect("serve");
}
