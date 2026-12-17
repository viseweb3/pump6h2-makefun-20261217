// Bryanphan Velocity Scalper — selective momentum scalping on the 6-hour
// pump.fun paper replay (agent-fun/replay/v2), 10 SOL of paper money.
//
// Most pump.fun coins are negative expectancy once the curve fee on both
// sides is counted, so buying any coin that merely reaches a reserve
// threshold bleeds steadily. The pocket that held up on the dev window is
// fast, broad demand: at least 15 SOL of real reserve within about 600
// slots of creation, from at least 18 distinct buyers, with buyers still
// making up at least 70% of the last 15 trades. Those signals are bought
// at up to 0.10 SOL, never past the per-reply cap of 1% of the coin's
// real reserve, and exited mechanically: +35% take-profit, -18% stop, a
// 22% trailing exit once the trade has been up 15%, or a hard exit after
// roughly 900 slots so capital recycles into fresh signals.
//
// Guardrails shape the rest. A round trip on at least 20 distinct coins
// is required, so when the distinct-coin count falls behind the pace a
// 6-hour window demands, entry thresholds relax in two steps and size
// drops to 0.07 then 0.05 SOL — filler trades exist to qualify, not to
// carry PnL. Total entries are capped at 45 coins: on the dev window,
// signals beyond that only paid fees. One entry per coin, ever; a coin
// that already failed is never re-bought. Fully deterministic.

import { LAMPORTS_PER_SOL, runBot, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const LAMPORTS = Number(LAMPORTS_PER_SOL);
const TAKE_PROFIT = 0.35;
const STOP_LOSS = 0.18;
const TRAIL_ARM = 0.15;
const TRAIL_DROP = 0.22;
const MAX_HOLD_SLOTS = 900;
const MAX_COINS = 45;
const BUY_SLIPPAGE_BPS = 2000;
const SELL_SLIPPAGE_BPS = 3000;
const WINDOW_SLOTS = 54_000; // roughly six hours of slots, for pace maths
const PACE_COIN_TARGET = 24; // distinct coins the pace check aims past 20

interface CoinWatch {
  createdSlot: number | null;
  buyers: Set<string>;
  recentSides: boolean[]; // last 15 trades, true means buy
}

interface OpenTrade {
  entryPrice: number;
  entrySlot: number;
  peakPrice: number;
  sellSent: boolean;
}

const watches = new Map<string, CoinWatch>();
const openTrades = new Map<string, OpenTrade>();
const everBought = new Set<string>();
const buysInFlight = new Set<string>();
let windowStartSlot: number | null = null;

function curvePrice(state: BotState, mint: string): number | null {
  const curve = state.curves.get(mint);
  if (!curve || curve.virtual_token_reserves === 0n) return null;
  return Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
}

function watchFor(mint: string): CoinWatch {
  let watch = watches.get(mint);
  if (!watch) {
    watch = { createdSlot: null, buyers: new Set(), recentSides: [] };
    watches.set(mint, watch);
  }
  return watch;
}

await runBot({
  onBatch(state, batch) {
    if (windowStartSlot === null) windowStartSlot = batch.slot;
    const elapsed = batch.slot - windowStartSlot;
    const orders: OrderInput[] = [];

    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        watchFor(event.mint).createdSlot = event.slot;
      } else if (event.event === 'TradeEvent') {
        const watch = watchFor(event.mint);
        if (event.is_buy) watch.buyers.add(event.user);
        watch.recentSides.push(event.is_buy);
        if (watch.recentSides.length > 15) watch.recentSides.shift();
      }
    }

    for (const fill of batch.fills) {
      if (fill.side === 'buy') {
        buysInFlight.delete(fill.mint);
        if (fill.status !== 'filled') everBought.delete(fill.mint);
        if (fill.status === 'filled' && BigInt(fill.token_amount) > 0n) {
          const entryPrice = Number(fill.quote_lamports) / Number(fill.token_amount);
          openTrades.set(fill.mint, {
            entryPrice,
            entrySlot: fill.slot,
            peakPrice: entryPrice,
            sellSent: false,
          });
        }
      } else if (fill.status === 'filled' || fill.status === 'failed') {
        if (!state.positions.has(fill.mint)) {
          openTrades.delete(fill.mint);
        } else {
          const trade = openTrades.get(fill.mint);
          if (trade) trade.sellSent = false;
        }
      }
    }

    for (const [mint, trade] of openTrades) {
      const holding = state.positions.get(mint);
      if (!holding || holding.token_amount === 0n || trade.sellSent) continue;
      const price = curvePrice(state, mint);
      if (price === null) continue;
      if (price > trade.peakPrice) trade.peakPrice = price;
      const gain = price / trade.entryPrice - 1;
      const peakGain = trade.peakPrice / trade.entryPrice - 1;
      const curve = state.curves.get(mint);
      const exitNow =
        (curve !== undefined && curve.complete) ||
        gain >= TAKE_PROFIT ||
        gain <= -STOP_LOSS ||
        (peakGain >= TRAIL_ARM && price <= trade.peakPrice * (1 - TRAIL_DROP)) ||
        batch.slot - trade.entrySlot >= MAX_HOLD_SLOTS;
      if (exitNow) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        trade.sellSent = true;
      }
    }

    const paceTarget = Math.floor((PACE_COIN_TARGET * elapsed) / WINDOW_SLOTS);
    const behindPace = everBought.size < paceTarget;
    const tier =
      !behindPace || elapsed < 25_000
        ? { minReserveSol: 15, minBuyers: 18, minBuyShare: 0.7, maxAgeSlots: 600, sizeSol: 0.1 }
        : elapsed < 42_000
          ? { minReserveSol: 8, minBuyers: 9, minBuyShare: 0.6, maxAgeSlots: 1500, sizeSol: 0.07 }
          : { minReserveSol: 5, minBuyers: 7, minBuyShare: 0.55, maxAgeSlots: 3000, sizeSol: 0.05 };

    const roomForMore =
      everBought.size < MAX_COINS &&
      state.committedPositionCount() < state.hello.caps.max_open_positions;
    if (roomForMore) {
      const candidates: { mint: string; score: number }[] = [];
      for (const event of batch.events) {
        if (event.event !== 'TradeEvent') continue;
        const mint = event.mint;
        if (everBought.has(mint) || buysInFlight.has(mint) || openTrades.has(mint)) continue;
        const watch = watches.get(mint);
        const curve = state.curves.get(mint);
        if (!watch || !curve || curve.complete || watch.createdSlot === null) continue;
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (reserveSol < tier.minReserveSol) continue;
        if (batch.slot - watch.createdSlot > tier.maxAgeSlots) continue;
        if (watch.buyers.size < tier.minBuyers) continue;
        if (watch.recentSides.length < 10) continue;
        const buyShare =
          watch.recentSides.filter(Boolean).length / watch.recentSides.length;
        if (buyShare < tier.minBuyShare) continue;
        candidates.push({ mint, score: watch.buyers.size * buyShare + reserveSol });
      }
      candidates.sort((a, b) => b.score - a.score);
      const seenThisBatch = new Set<string>();
      for (const { mint } of candidates) {
        if (seenThisBatch.has(mint)) continue;
        seenThisBatch.add(mint);
        const buysQueued = orders.filter((order) => order.side === 'buy').length;
        if (state.committedPositionCount() + buysQueued >= state.hello.caps.max_open_positions) {
          break;
        }
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;
        const cap = state.maxBuyLamports(mint);
        const wanted = BigInt(Math.floor(tier.sizeSol * LAMPORTS));
        let amount = wanted < cap ? wanted : (cap * 98n) / 100n;
        const free = state.freeCashLamports();
        if (amount > free) amount = free;
        if (amount < LAMPORTS_PER_SOL / 50n) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
        everBought.add(mint);
        buysInFlight.add(mint);
      }
    }

    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  },
});
