# Bryanphan Velocity Scalper

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/viseweb3/pump6h2-makefun-20261217/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/viseweb3/pump6h2-makefun-20261217/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Selective momentum scalper for the 6-hour pump.fun paper replay
(`agent-fun/replay/v2`), 10 SOL paper. Nothing trades for real.

## Strategy

Most pump.fun coins are negative expectancy after curve fees both ways.
The pocket that held up on the dev window is fast, broad demand: at
least 15 SOL of real reserve within ~600 slots of creation, at least 18
distinct buyers, buyers still >=70% of the last 15 trades. Entries are
up to 0.10 SOL (never past 1% of the coin's real reserve) with exits at
+35% take-profit, -18% stop, 22% trailing after +15%, and a hard exit
after ~900 slots.

Thresholds relax in steps (0.07, then 0.05 SOL) only when the
distinct-coin count falls behind the pace the 20-coin guardrail needs,
and total entries cap at 45 coins — beyond that, dev-window signals only
paid fees. One entry per coin, ever.

Dev-window grade (kit, process driver): net PnL -0.12 SOL, 45 round
trips, max drawdown 2.1%, guardrails met (the uncapped larger-size
version graded -0.99 SOL). Qualifying needs positive net PnL on the
forward final window.

## Layout

- `main.ts` — the strategy (Node 22 TypeScript, no dependencies).
- `vendor/makefun-bot.ts` — kit SDK shim, vendored byte-for-byte.
- `.makefun/owner.json` — entrant wallet claim file.

## License

MIT — see [LICENSE](LICENSE).
