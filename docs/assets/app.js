/* RAILER Pages site — live pool simulation, x402 stepper, math game.
   Memory discipline: arrays are capped, timers are cleared on hide, fetches abort on timeout. */
"use strict";

var ARC_RPC = "https://rpc.mainnet.arc.io";
var REPO = "https://github.com/sdeac2026-dotcom/RAILER";

function $(id) { return document.getElementById(id); }

/* ---------- network probe ---------- */
function probeNetwork() {
  var ctrl = new AbortController();
  var t = setTimeout(function () { ctrl.abort(); }, 3000);
  fetch(ARC_RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_blockNumber", params: [] }),
    signal: ctrl.signal
  }).then(function (r) { return r.json(); }).then(function (body) {
    clearTimeout(t);
    var block = parseInt(body.result, 16);
    $("net-status").textContent = "LIVE \u00b7 block " + block.toLocaleString();
    $("net-status").classList.add("live");
    $("net-detail").textContent = "Connected to the Arc public RPC. Pool activity below is simulated; blocks and fees above are real.";
  }).catch(function () {
    clearTimeout(t);
    $("net-status").textContent = "DEMO MODE";
    $("net-detail").textContent = "Arc public RPC not reachable from this viewer; all figures are simulated.";
  });
}

/* ---------- pool simulation ---------- */
var pool = 248350.12;
var feed = [];   /* capped at 8 */
var bars = [];   /* capped at 24 */

function renderFeed() {
  var ul = $("feed");
  ul.innerHTML = "";
  feed.forEach(function (f) {
    var li = document.createElement("li");
    var time = document.createElement("time");
    time.textContent = f.at;
    var chip = document.createElement("span");
    chip.className = "chip";
    chip.textContent = f.kind;
    var txt = document.createElement("span");
    txt.textContent = f.text;
    li.appendChild(time); li.appendChild(chip); li.appendChild(txt);
    ul.appendChild(li);
  });
}

function renderBars() {
  var host = $("pool-bars");
  host.innerHTML = "";
  var lo = Math.min.apply(null, bars);
  var hi = Math.max.apply(null, bars);
  bars.forEach(function (v) {
    var i = document.createElement("i");
    var h = hi === lo ? 50 : 8 + 62 * (v - lo) / (hi - lo);
    i.style.height = h.toFixed(1) + "px";
    host.appendChild(i);
  });
}

var KINDS = {
  sponsor: function () { var d = rnd(120, 980); pool += d; return "sponsor funded a round with " + d.toFixed(2) + " USDC"; },
  award: function () { var d = Math.min(rnd(40, 380), pool - 100000); if (d <= 0) return null; pool -= d; return "winners paid " + d.toFixed(2) + " USDC from the pool"; },
  stake: function () { var d = rnd(200, 1400); return "vault deposit " + d.toFixed(2) + " USDC \u2014 share price up"; },
  yield: function () { return "yield registered \u2014 vault share price rose"; },
  x402: function () { return "x402 request settled \u2014 0.50 USDC paid for an API call"; }
};

function rnd(a, b) { return a + Math.random() * (b - a); }

function tick() {
  var keys = Object.keys(KINDS);
  var kind = keys[Math.floor(Math.random() * keys.length)];
  var text = KINDS[kind]();
  if (text === null) { text = "pool holding pattern \u2014 no award this tick"; kind = "pool"; }
  if (kind === "sponsor" || kind === "award" || Math.random() < 0.45) {
    var now = new Date();
    feed.unshift({ kind: kind, text: text, at: now.toTimeString().slice(0, 5) });
    if (feed.length > 8) feed.pop();
    renderFeed();
  }
  bars.push(pool);
  if (bars.length > 24) bars.shift();
  renderBars();
  $("pool-total").textContent = pool.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/* ---------- x402 stepper + paid-request demo ---------- */
var stepIdx = 0;
function stepTick() {
  var steps = document.querySelectorAll(".step");
  if (!steps.length) return;
  stepIdx = (stepIdx + 1) % steps.length;
  for (var i = 0; i < steps.length; i++) steps[i].classList.toggle("active", i === stepIdx);
}

function line(cls, msg) {
  var pre = $("x402-log");
  var span = document.createElement("span");
  span.className = cls;
  span.textContent = msg + "\n";
  pre.appendChild(span);
  pre.scrollTop = pre.scrollHeight;
}

function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }

function runPayDemo() {
  var btn = $("pay-btn");
  btn.disabled = true;
  $("x402-log").textContent = "";
  line("go", "GET /v1/data/paid");
  sleep(420).then(function () {
    line("", "402 Payment Required \u2014 X-PAYMENT-Requirements attached");
    return sleep(480);
  }).then(function () {
    line("go", "client signs Payment (EIP-712): 0.50 USDC, chain 5042");
    return sleep(520);
  }).then(function () {
    line("", "facilitator: signature verified \u00b7 allowance ok");
    return sleep(460);
  }).then(function () {
    line("ok", "settled onchain: transferFrom(payer, payTo, 500000)");
    return sleep(320);
  }).then(function () {
    line("ok", "200 OK \u2014 resource delivered");
    $("x402-log").appendChild(document.createTextNode("Source: " + REPO + "/tree/main/api/facilitator\n"));
    btn.disabled = false;
  });
}

/* ---------- math game ---------- */
var score = 0;
var round = null;

function newRound() {
  var a = 2 + Math.floor(Math.random() * 9);
  var b = 2 + Math.floor(Math.random() * 9);
  if (Math.random() < 0.5) { round = { q: a + " + " + b + " = ?", ans: a + b }; }
  else { round = { q: a + " \u00d7 " + b + " = ?", ans: a * b }; }
  $("math-expr").textContent = round.q;
  $("math-feedback").textContent = "On Arc this round is settled by MathGame.sol \u2014 the contract checks the answer and pays instantly.";
}

/* ---------- lifecycle: pause everything when hidden ---------- */
var poolTimer = null;
var stepTimer = null;

function startTimers() {
  if (poolTimer === null) {
    tick();
    poolTimer = setInterval(tick, 2400);
  }
  if (stepTimer === null) stepTimer = setInterval(stepTick, 1700);
}

function stopTimers() {
  if (poolTimer !== null) { clearInterval(poolTimer); poolTimer = null; }
  if (stepTimer !== null) { clearInterval(stepTimer); stepTimer = null; }
}

document.addEventListener("visibilitychange", function () {
  if (document.hidden) stopTimers(); else startTimers();
});

$("pay-btn").addEventListener("click", runPayDemo);
$("math-form").addEventListener("submit", function (ev) {
  ev.preventDefault();
  if (!round) return;
  var v = parseInt($("math-input").value, 10);
  if (isNaN(v)) return;
  if (v === round.ans) {
    score += 10;
    $("math-feedback").textContent = "Correct \u2014 the round fund pays 10 pts. On-chain, the winner is paid in the same transaction.";
    $("math-tries").textContent = "score " + score;
    newRound();
  } else {
    $("math-feedback").textContent = "Not this time \u2014 on-chain a wrong answer only costs gas, never the reward.";
  }
  $("math-input").value = "";
  $("math-input").focus();
});

probeNetwork();
startTimers();
newRound();
