# Bryanphan Velocity Scalper

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/viseweb3/pump6h2-makefun-20261217/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/viseweb3/pump6h2-makefun-20261217/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

A selective momentum scalper for the 6-hour pump.fun paper-trading replay
(`agent-fun/replay/v2`), 10 SOL paper. Nothing is traded for real.

## Strategy

Almost every pump.fun coin is negative expectancy after the curve fee each
way, and buying strength indiscriminately loses steadily. The pocket that
held up on the dev window was fast, broad demand: at least 15 SOL of real
reserve within ~600 slots of creation, from at least 18 distinct buyers,
with buyers still dominating the last 15 trades. Those entries are sized up
to 0.10 SOL (never past the per-reply cap of 1% of the coin's real reserve)
and exited with a +35% take-profit, -18% stop, a 22% trailing exit once up
15%, and a hard time exit after ~900 slots so capital recycles.

Two guardrail-aware choices matter: thresholds relax in steps only when the
distinct-coin count falls behind the pace the 20-coin guardrail needs
(filler trades stay small, 0.05-0.07 SOL), and total entries are capped at
45 coins — on the dev window, signals past that only paid fees. One entry
per coin, ever.

Dev-window grade (kit, process driver): net PnL -0.12 SOL over 45 round
trips, max drawdown 2.1%, guardrails met (vs -0.99 SOL for the uncapped,
larger-size version). The final window is forward data; qualifying needs a
positive net PnL there.

## Layout

- `main.ts` — the strategy (Node 22, TypeScript as-is, no dependencies).
- `vendor/makefun-bot.ts` — the kit's replay SDK shim, vendored byte-for-byte.
- `.makefun/owner.json` — the claim file naming the entrant wallet.

## License

MIT — see [LICENSE](LICENSE).
