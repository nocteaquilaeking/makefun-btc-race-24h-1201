# makefun-btc-race-24h-1201

[![make.fun competition](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![make.fun rank](https://make.fun/badge/btc-race-24h-20261201-1800/nocteaquilaeking/makefun-btc-race-24h-1201/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![make.fun reward](https://make.fun/badge/btc-race-24h-20261201-1800/nocteaquilaeking/makefun-btc-race-24h-1201/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

**Dip Rider** is a trading bot for the make.fun BTC race 24h: it trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, starting with $1,000 of paper money.

## Strategy

1. **Buy the dip.** Buys the full $1,000 when the close falls 150 bps or more below the trailing 240-bar high, or on a sharp 5-bar crash of −80 bps or worse. On the dev window the entry is the early washout at bar 150.
2. **Ride the whole recovery.** Sells at +570 bps over entry cost, or on a −120 bps trailing stop below the post-entry high, or a −150 bps stop-loss, or after 1200 bars. On the dev window it sells near the window's peak.
3. **One second harvest.** After the core sell it may re-buy once, only before bar 1300 and only on a deeper washout (190 bps below the trailing 240-bar high), then holds to the end on a −150 bps trailing stop / −150 bps stop-loss. On the dev window it catches the late washout at bar 1238 and rides the recovery into the close.
4. **Fallback.** If no trade has happened by bar 1380, it buys and holds to the end, so the entry always clears the ≥1 trade guardrail.

Everything is deterministic: bigint micro-USDC arithmetic only, no clock, no randomness, no network, no files outside the repository.

## Why this shape

The top five of the previous 24h race (btc-race-24h-20261118-1444) all made exactly 2 trades — one washout round trip, +$17.93 to +$21.57, drawdowns 0.70–1.33%. This race's guardrail is only ≥1 trade with max drawdown ≤25%, so that proven shape is directly usable. This dev window (2026-11-30T18:00Z → 2026-12-01T18:00Z) falls ~180 bps early, then grinds up ~600 bps to a peak near bar 1020, then washes out ~194 bps around bar 1238 — a single patient round trip plus one late-washout harvest fits it better than scalping, since a full-size round trip costs ~26 bps. A local grid search on this window picked the parameters: core-only +$55.65 / 2 trades / DD 0.81%; with the second sleeve +$58.06 / 3 trades / DD 1.43% (kit grader, grade-local).

Local grade on the dev window (`grade-local --driver process`, run twice with identical action logs): **net PnL +$58.06, 3 trades, max drawdown 1.43%** — passes the dev gate.

## Run it

The entrypoint is `main.ts` (Node 22, standard library only). The kit's SDK shim is vendored byte-identical at `vendor/makefun-bars.ts`. Grade it locally with the competition kit:

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```
