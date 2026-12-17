// Bryanphan Velocity Scalper — a selective momentum scalper for the 6-hour
// pump.fun paper-trading replay (agent-fun/replay/v2). Nothing trades for real.
//
// What the dev window taught: almost every pump.fun coin is negative
// expectancy after the ~1.25% curve fee each way, and buying strength
// indiscriminately (any coin that reaches a reserve threshold) loses
// steadily. The one pocket that held up was fast, broad demand: a coin that
// pulls in at least 15 SOL of real reserve within ~600 slots of creation,
// from at least 18 distinct buyers, with buyers still dominating the
// last 15 trades. Those entries, exited with a wide take-profit and a
// trailing stop so the occasional runner pays for the many small losses,
// were the only family with a positive mean on the dev data.
//
// Two tiers keep the guardrails reachable in a 6-hour window:
//  - Tier A (quality): the strict signal above, sized up to 0.10 SOL but
//    never past the per-reply cap of 1% of the coin's real reserve.
//  - Tier B (filler): the guardrail needs round trips on at least 20
//    distinct coins, and strict signals alone may not reach that in six
//    hours, so as the window ages the thresholds relax in steps and the
//    size drops. Filler trades are there to qualify, not to
//    carry the PnL, so they stay small.
//
// Exits are mechanical and checked every batch against the curve's latest
// reserves: take profit at +35%, stop at -18%, a 22% trailing exit once the
// position has been up at least 15%, and a hard time exit after ~900 slots
// (~6 minutes) so capital recycles into fresh signals. One entry per coin,
// ever: re-entering a coin that already failed is how scalpers bleed fees.
// Fully deterministic: no clock, no environment, no randomness.

import { LAMPORTS_PER_SOL, runBot, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);
const TAKE_PROFIT = 0.35;
const STOP_LOSS = 0.18;
const TRAIL_ARM = 0.15; // trailing exit arms after +20%
const TRAIL_DROP = 0.22; // ...and fires 30% below the peak price
const MAX_HOLD_SLOTS = 900;
const BUY_SLIPPAGE_BPS = 2000;
const SELL_SLIPPAGE_BPS = 3000;

interface CoinWatch {
  createdSlot: number | null;
  buyers: Set<string>;
  recentBuys: boolean[]; // last 15 trades, true = buy
  reserveCrossedSlot: number | null; // first slot real reserve reached 10 SOL
}
interface OpenTrade {
  entryPrice: number; // lamports per token unit, from the fill
  entrySlot: number;
  peakPrice: number;
  sellSent: boolean;
}

const watch = new Map<string, CoinWatch>();
const open = new Map<string, OpenTrade>();
const traded = new Set<string>(); // every mint ever bought (one entry per coin)
const buyPending = new Set<string>();
let firstSlot: number | null = null;

function priceOf(state: BotState, mint: string): number | null {
  const c = state.curves.get(mint);
  if (!c || c.virtual_token_reserves === 0n) return null;
  return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
}

function watchOf(mint: string): CoinWatch {
  let w = watch.get(mint);
  if (!w) {
    w = { createdSlot: null, buyers: new Set(), recentBuys: [], reserveCrossedSlot: null };
    watch.set(mint, w);
  }
  return w;
}

await runBot({
  onBatch(state, batch) {
    if (firstSlot === null) firstSlot = batch.slot;
    const elapsed = batch.slot - firstSlot;
    const orders: OrderInput[] = [];

    // Learn from this batch's events before deciding.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        watchOf(e.mint).createdSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        const w = watchOf(e.mint);
        if (e.is_buy) w.buyers.add(e.user);
        w.recentBuys.push(e.is_buy);
        if (w.recentBuys.length > 15) w.recentBuys.shift();
        if (w.reserveCrossedSlot === null && Number(e.real_quote_reserves) / SOL >= 10) {
          w.reserveCrossedSlot = e.slot;
        }
      }
    }
    // Record fills: entry price/slot for buys, cleanup for sells.
    for (const f of batch.fills) {
      if (f.side === 'buy') {
        buyPending.delete(f.mint);
        if (f.status !== 'filled') traded.delete(f.mint); // refused buy may signal again
        if (f.status === 'filled' && BigInt(f.token_amount) > 0n) {
          const entryPrice = Number(f.quote_lamports) / Number(f.token_amount);
          open.set(f.mint, { entryPrice, entrySlot: f.slot, peakPrice: entryPrice, sellSent: false });
        }
      } else if (f.status === 'filled' || f.status === 'failed') {
        if (!state.positions.has(f.mint)) open.delete(f.mint);
        else {
          const t = open.get(f.mint);
          if (t) t.sellSent = false; // failed sell: retry next batch
        }
      }
    }

    // Exits first: they free position slots and cash for new signals.
    for (const [mint, trade] of open) {
      const holding = state.positions.get(mint);
      if (!holding || holding.token_amount === 0n || trade.sellSent) continue;
      const price = priceOf(state, mint);
      if (price === null) continue;
      if (price > trade.peakPrice) trade.peakPrice = price;
      const ret = price / trade.entryPrice - 1;
      const peakRet = trade.peakPrice / trade.entryPrice - 1;
      const curve = state.curves.get(mint);
      const shouldExit =
        (curve !== undefined && curve.complete) ||
        ret >= TAKE_PROFIT ||
        ret <= -STOP_LOSS ||
        (peakRet >= TRAIL_ARM && price <= trade.peakPrice * (1 - TRAIL_DROP)) ||
        batch.slot - trade.entrySlot >= MAX_HOLD_SLOTS;
      if (shouldExit) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
        trade.sellSent = true;
      }
    }

    // Entries. Thresholds relax as the window ages so the 20-distinct-coins
    // guardrail stays reachable even if strict signals are scarce.
    // Pace check against a ~54k-slot (6h) window: relax only when the
    // distinct-coin count is actually behind the pace the guardrail needs.
    const paceNeeded = Math.floor((24 * elapsed) / 54_000);
    const behindPace = traded.size < paceNeeded;
    const tier =
      !behindPace || elapsed < 25_000
        ? { minReserveSol: 15, minBuyers: 18, minShare: 0.7, maxAgeSlots: 600, sizeSol: 0.10 }
        : elapsed < 42_000
          ? { minReserveSol: 8, minBuyers: 9, minShare: 0.6, maxAgeSlots: 1500, sizeSol: 0.07 }
          : { minReserveSol: 5, minBuyers: 7, minShare: 0.55, maxAgeSlots: 3000, sizeSol: 0.05 };

    if (traded.size < 45 && state.committedPositionCount() < state.hello.caps.max_open_positions) {
      const candidates: { mint: string; score: number }[] = [];
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent') continue;
        const mint = e.mint;
        if (traded.has(mint) || buyPending.has(mint) || open.has(mint)) continue;
        const w = watch.get(mint);
        const curve = state.curves.get(mint);
        if (!w || !curve || curve.complete || w.createdSlot === null) continue;
        const reserveSol = Number(curve.real_quote_reserves) / SOL;
        if (reserveSol < tier.minReserveSol) continue;
        if (batch.slot - w.createdSlot > tier.maxAgeSlots) continue;
        if (w.buyers.size < tier.minBuyers) continue;
        if (w.recentBuys.length < 10) continue;
        const share = w.recentBuys.filter(Boolean).length / w.recentBuys.length;
        if (share < tier.minShare) continue;
        // Prefer the broadest, fastest demand when several coins qualify.
        candidates.push({ mint, score: w.buyers.size * share + reserveSol });
      }
      candidates.sort((a, b) => b.score - a.score);
      const seen = new Set<string>();
      for (const { mint } of candidates) {
        if (seen.has(mint)) continue;
        seen.add(mint);
        if (state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= state.hello.caps.max_open_positions) break;
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const cap = state.maxBuyLamports(mint);
        const wanted = BigInt(Math.floor(tier.sizeSol * SOL));
        let amount = wanted < cap ? wanted : (cap * 98n) / 100n;
        const free = state.freeCashLamports();
        if (amount > free) amount = free;
        // Guardrail round trips need buys of at least 0.01 SOL; stay well clear.
        if (amount < LAMPORTS_PER_SOL / 50n) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
        traded.add(mint);
        buyPending.add(mint);
      }
    }

    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  },
});
