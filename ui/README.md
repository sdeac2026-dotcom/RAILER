# ui — RAILER console

React 18 · TypeScript strict · Vite. Theme: yellow / gold / white / black / deep blue.

```bash
npm install
npm run dev        # http://127.0.0.1:5173 (proxies /v1 to rails)
npm run build      # production bundle to dist/
```

Panels: dashboard (pool + audit chain), on-ramp (fiat → USDC quotes), staking
(vault math), games (math round mirror), x402 (paid-request walkthrough).

Demo mode: without `VITE_API_BASE` the app serves local demo data so it always
renders. Set `VITE_API_BASE=http://127.0.0.1:8787` to talk to rails for real.
