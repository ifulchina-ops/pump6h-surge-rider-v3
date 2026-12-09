# Pump.fun 6H Paper Sprint — Surge Rider

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/ifulchina-ops/pump6h-surge-rider-v3/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/ifulchina-ops/pump6h-surge-rider-v3/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Bounty: https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by net PnL). It rides the few bonding curves that surge
toward completion instead of scalping launches:

- **Signal.** Each coin's trade tape is scored over a rolling 160-slot window: net SOL
  inflow, distinct buyers, trade count, two-way flow (sells/buys ratio), and a real-SOL
  reserve floor, so entries only open on broad, proven demand.
- **Sizing.** A first buy is followed by pyramided adds on later batches while inflow
  holds; every order respects the harness cap of 1% of the real reserve per batch, so
  size grows with the curve itself. Per-coin stake and total exposure are capped.
- **Exits.** A tight stop cuts losers; a partial take-profit banks part of a runner,
  then a trailing stop (widened once the curve looks durable) lets the rest ride.
  Inflow-reversal, creator-sell, and outsized-sell exits close positions whose tape
  breaks. A stronger new surge can rotate out the weakest held coin.
- **Guardrails.** Tiny probe round trips pace the run over 20+ coins and 200+ fills
  when real signals are scarce.

Parameters were tuned on the kit's dev window with the local simulator, preferring
flat regions of the parameter grid over single best cells. Dev result: net PnL
+16.3 SOL on 10 SOL capital (return 1.63), max drawdown 0.19, 27 coins traded.

## Layout

- `main.ts` — entrypoint; wires the strategy into the vendored SDK runner.
- `strategy.ts` — the surge-rider strategy (pure function of the batches fed in).
- `vendor/agentfun-bot.ts` — byte-identical copy of the kit's `sdk/ts` protocol shim.

## License

0BSD — see `LICENSE`.
