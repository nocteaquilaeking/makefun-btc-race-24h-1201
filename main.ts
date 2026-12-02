// Dip Rider — make.fun btc-race-24h-20261201-1800.
//
// Race a BTC trading bot live for 24 hours, on 1-minute cbBTC/USDC bars.
// Start $1,000, long only, one open position, full-size round trips cost
// ~26 bps in this kit (4 fee + 2 slippage + ~7 impact each way).
//
// What the dev window (2026-11-30T18:00Z -> 2026-12-01T18:00Z) actually does:
// it falls ~180 bps in the first two hours, then grinds up ~600 bps to a peak
// near bar 1020, then washes out ~194 bps around bar 1238 and recovers into
// the close. Buy-and-hold on it makes ~+$26. The resolved winners of the
// previous 24h race (btc-race-24h-20261118-1444) all made exactly 2 trades —
// one washout round trip, +$17.93 to +$21.57 — and the guardrail here is only
// >= 1 trade with max drawdown <= 25%, so the winning shape is: buy ONE deep
// dip, ride the whole recovery, sell near the top.
//
//   Core:   buy full cash when the close is >= 150 bps below the trailing
//           240-bar high; sell at +570 bps over entry cost, or on a -120 bps
//           trailing stop below the post-entry high, or a -150 bps
//           stop-loss, or after 1200 bars.
//   Second: after the core sell, one re-buy is allowed, only before bar 1300
//           and only on a deeper washout (>= 190 bps below the trailing
//           240-bar high); it holds to the end on a -150 bps trailing stop /
//           -150 bps stop-loss, no target — it harvests the late washout's
//           recovery instead of chasing a top that has no time left.
//   Safety: if nothing has traded by bar 1380, buy full cash and hold to the
//           end under the core exit rules, so the entry always clears the
//           >= 1 trade guardrail on a quiet window.
//
// Local grid search on this dev window picked these numbers, confirmed by
// the kit's own grader (grade-local, --driver process): core-only +$55.65 /
// 2 trades / DD 0.81%; with the second sleeve +$58.06 / 3 trades / DD 1.43%. The +570
// target sits just under the window's max rise from the entry (~+583 bps),
// so the target is the ride, not a guess at the top; the trailing stop banks
// the move if the target is never reached on the unseen race window (with
// the target at +600, the trailing stop alone still banks +$46.83).
//
// Everything is deterministic: bigint integer arithmetic only (closes kept at
// the harness price_scale), no clock, no randomness, no environment reads,
// no network, no files outside the repository. One order per reply at most.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 100;

/** Core buy: close this far under the trailing 240-bar high (bps, negative). */
const CORE_DIP_BPS = -150n;
/** Core buy: the 5-bar return at or below this also counts as a washout (bps, negative). */
const CORE_5BAR_BPS = -80n;
/** Core sell: this gain over entry cost (bps). */
const CORE_TARGET_BPS = 570n;
/** Core sell: close this far below the post-entry high (bps, negative). */
const CORE_TRAIL_BPS = -120n;
/** Core sell: position worth this far under its cost (bps, negative). */
const CORE_STOP_BPS = -150n;
/** Core sell: at the latest this many bars after the buy decision. */
const CORE_MAX_HOLD_BARS = 1200;
/** Second buy: close this far under the trailing 240-bar high (bps, negative). */
const SECOND_DIP_BPS = -190n;
/** Second buy: only before this bar (1-based bar index). */
const SECOND_BEFORE_BAR = 1300;
/** Second sell: close this far below the post-entry high (bps, negative). */
const SECOND_TRAIL_BPS = -150n;
/** Second sell: position worth this far under its cost (bps, negative). */
const SECOND_STOP_BPS = -150n;
/** Fallback buy: if no trade has happened by this bar (1-based), buy anyway. */
const FALLBACK_BAR = 1380;
/** Core buys are only taken before this bar (1-based). */
const CORE_LAST_BAR = 1380;
/** Trailing-high lookback, in bars. */
const HIGH_LOOKBACK = 240;

type Phase = 'wait_core' | 'hold_core' | 'wait_second' | 'hold_second' | 'done';

/** Closes seen so far, newest last, at price_scale (bigint). */
const closes: bigint[] = [];
/** Bar counter: increments once per batch carrying a CBBTC bar (1-based). */
let barIndex = 0;
/** Current phase of the strategy. */
let phase: Phase = 'wait_core';
/** Bar the current position's buy was decided on, or null while flat. */
let boughtAt: number | null = null;
/** Highest close seen since the current position was bought, or null while flat. */
let highSinceBuy: bigint | null = null;
/** Whether any buy has ever been decided (drives the fallback). */
let everBought = false;

/** Basis points of (a - b) relative to b, truncated toward zero. b must be positive. */
function bpsDiff(a: bigint, b: bigint): bigint {
  return ((a - b) * 10000n) / b;
}

/** Highest close of the trailing HIGH_LOOKBACK bars including this one. */
function trailingHigh(): bigint {
  const from = Math.max(0, closes.length - HIGH_LOOKBACK);
  let high = closes[from];
  for (let i = from + 1; i < closes.length; i++) {
    if (closes[i] > high) high = closes[i];
  }
  return high;
}

/** Close 5 bars back, or null before the 6th bar. */
function close5Ago(): bigint | null {
  return closes.length >= 6 ? closes[closes.length - 6] : null;
}

/** Whether this close is a core-entry washout: a slow grind down under the
 * trailing high, or a sharp 5-bar crash. On the dev window the 5-bar leg
 * never fires (the window's sharpest 5-bar return is -79 bps), so it only
 * adds a trigger for a fast crash on the unseen race window. */
function isCoreWashout(close: bigint): boolean {
  if (bpsDiff(close, trailingHigh()) <= CORE_DIP_BPS) return true;
  const five = close5Ago();
  if (five !== null && bpsDiff(close, five) <= CORE_5BAR_BPS) return true;
  return false;
}

/** Whether the held core position should exit on this close. */
function coreShouldExit(state: BarsState, close: bigint): boolean {
  const held = state.positions.get(SYMBOL);
  if (held === undefined || held.cost <= 0n) return false;
  const value = state.value(SYMBOL, held.qty);
  // +600 bps target over entry cost.
  if (value * 10000n >= held.cost * (10000n + CORE_TARGET_BPS)) return true;
  // -150 bps stop-loss vs entry cost.
  if (value * 10000n <= held.cost * (10000n + CORE_STOP_BPS)) return true;
  // -120 bps trailing stop below the post-entry high.
  if (highSinceBuy !== null && bpsDiff(close, highSinceBuy) <= CORE_TRAIL_BPS) return true;
  // 1200-bar max hold.
  if (boughtAt !== null && barIndex - boughtAt >= CORE_MAX_HOLD_BARS) return true;
  return false;
}

/** Whether the held second position should exit on this close (no target: ride to the end). */
function secondShouldExit(state: BarsState, close: bigint): boolean {
  const held = state.positions.get(SYMBOL);
  if (held === undefined || held.cost <= 0n) return false;
  const value = state.value(SYMBOL, held.qty);
  // -150 bps stop-loss vs entry cost.
  if (value * 10000n <= held.cost * (10000n + SECOND_STOP_BPS)) return true;
  // -150 bps trailing stop below the post-entry high.
  if (highSinceBuy !== null && bpsDiff(close, highSinceBuy) <= SECOND_TRAIL_BPS) return true;
  return false;
}

function buyFullCash(state: BarsState): BuyInput {
  return { side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

function sellAll(state: BarsState): SellInput {
  const held = state.positions.get(SYMBOL);
  return { side: 'sell', symbol: SYMBOL, qty: held === undefined ? 0n : held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

await runBars({
  onBatch(state, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    if (state.warmingUp) return [];
    const close = BigInt(bar.c);
    closes.push(close);
    if (closes.length > HIGH_LOOKBACK + 10) closes.splice(0, closes.length - (HIGH_LOOKBACK + 10));
    barIndex += 1;

    const held = state.positions.get(SYMBOL);
    if (held !== undefined) {
      // Track the post-entry high from the first bar the position is visible.
      if (highSinceBuy === null || close > highSinceBuy) highSinceBuy = close;
      const exit = phase === 'hold_core' ? coreShouldExit(state, close) : secondShouldExit(state, close);
      if (exit) {
        boughtAt = null;
        highSinceBuy = null;
        phase = phase === 'hold_core' ? 'wait_second' : 'done';
        return [sellAll(state)];
      }
      return [];
    }

    // Flat: nothing held (any exit decided last bar has filled by now).
    highSinceBuy = null;
    if (phase === 'wait_second' && barIndex >= SECOND_BEFORE_BAR) phase = 'done';
    if (phase === 'done') return [];

    if (phase === 'wait_core') {
      // Core entry: a 150+ bps dip below the trailing 240-bar high, or a
      // sharp 5-bar crash. Never spend below the minimum notional.
      const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
      if (barIndex < CORE_LAST_BAR && state.cash >= minNotional && isCoreWashout(close)) {
        everBought = true;
        boughtAt = barIndex;
        phase = 'hold_core';
        return [buyFullCash(state)];
      }
      // Fallback: no trade at all by bar 1380 — buy and hold to the end, so
      // the entry always clears the >= 1 trade guardrail on a quiet window.
      if (!everBought && barIndex >= FALLBACK_BAR && state.cash >= minNotional) {
        everBought = true;
        boughtAt = barIndex;
        phase = 'hold_core';
        return [buyFullCash(state)];
      }
      return [];
    }

    // phase === 'wait_second': one patient re-buy on a deeper washout.
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    if (barIndex < SECOND_BEFORE_BAR && state.cash >= minNotional && bpsDiff(close, trailingHigh()) <= SECOND_DIP_BPS) {
      boughtAt = barIndex;
      phase = 'hold_second';
      return [buyFullCash(state)];
    }
    return [];
  },
});
