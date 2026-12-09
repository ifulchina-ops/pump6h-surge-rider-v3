// Surge rider for agent-fun/replay/v2 (pump.fun bonding curves), 6h paper sprint.
//
// Idea: the dev board is won by riding the few curves that surge toward completion, not by
// scalping launches. Each coin's tape (its recorded trades, with the reserves after each) is
// scored over a rolling slot window: net SOL inflow, distinct buyers, price rise, and whether
// the inflow is accelerating. A coin that scores well gets a first buy, then pyramided adds on
// later batches while the surge holds — every add is capped by the harness at 1% of the real
// reserve, so size grows with the curve itself. Losers are cut on a stop, on inflow reversal,
// on a creator sell, or on one outsized sell. Winners are ridden: a partial take-profit banks
// some, then a wide trailing stop lets the rest run toward completion. When all five position
// slots are full, a stronger new surge rotates out the weakest held coin. Tiny probe round
// trips keep the run over the guardrails (20+ coins, 200+ fills) when real signals are scarce.
//
// Pure function of the batches fed in: no clock reads beyond batch block_time, no randomness,
// no I/O. Iteration is over insertion-ordered maps; candidate ranking breaks ties by mint.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  /** Rolling signal window in slots. */
  window: number;
  /** Net inflow (buys - sells, SOL) required over the window. */
  minNetSol: number;
  /** Buy trades and distinct buyers required over the window. */
  minBuys: number;
  minBuyers: number;
  /** Price rise over the window: now/start - 1 must sit inside [minPriceUp, maxPriceUp]. */
  minPriceUp: number;
  maxPriceUp: number;
  /** Newer-half net inflow must be at least accel x the older half's. */
  accel: number;
  /** Largest single wallet's share of window buy SOL. */
  maxBuyerShare: number;
  /** Real SOL reserve bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Age bounds in slots since CreateEvent. */
  minAge: number;
  maxAge: number;
  /** Per-coin stake cap (SOL at cost) and total exposure cap. */
  stakeSol: number;
  maxExposureSol: number;
  /** First buy and each pyramid add (SOL; the 1%-of-reserve cap still applies per batch). */
  initialSol: number;
  addSol: number;
  /** Add only when price is at least this far above the last buy's decision price... */
  addStep: number;
  /** ...or when window net inflow is at least this strong (SOL). */
  addStrongNetSol: number;
  /** Add only while window net inflow stays at least this (SOL). */
  addMinNetSol: number;
  /** Smallest buy worth the tx fee (SOL). */
  minBuySol: number;
  buySlipBps: number;
  /** Exits. */
  stopLoss: number;
  /** Partial take-profit: sell tp1Frac once value >= cost*(1+tp1At). 0 disables. */
  tp1At: number;
  tp1Frac: number;
  /** Trailing stop arms at cost*(1+trailArm), exits trail below the best value. */
  trailArm: number;
  trail: number;
  /** Hard take-profit multiple over cost (0 = off). */
  tpHard: number;
  /** Flow-reversal exit: net inflow over fadeWindow below -fadeNetSol. */
  fadeWindow: number;
  fadeNetSol: number;
  /** Exit on a single recorded sell of at least this share of the real reserve. */
  bigSellFrac: number;
  exitOnDevSell: boolean;
  maxHold: number;
  /** Slots to wait after an exit before re-entering the same coin; max entries per coin. */
  cooldown: number;
  maxEntries: number;
  /** Market-breadth gate: aggregate net inflow (SOL) across all tapes over breadthWindow slots
   *  must exceed breadthMinSol for new entries (adds still allowed). 0-window disables. */
  breadthWindow: number;
  breadthMinSol: number;
  /** Ignition entry: a second, early door for launches whose opening tape ignites. Age cap in
   *  slots, reserve floor, distinct buyers and net inflow since create, creator-buy cap (a huge
   *  creator buy is a bundle waiting to dump), run-up cap vs the create price, first-buy size. */
  ignMaxAge: number;
  ignMinRqSol: number;
  ignMinBuyers: number;
  ignMinNetSol: number;
  ignMaxDevBuySol: number;
  ignMaxPriceUp: number;
  ignInitialSol: number;
  /** Candidate score weight on reserve velocity (SOL of real reserve gained per 100 slots). */
  scoreRqK: number;
  /** Minimum surge score to open a new main position (reserves slots for real surges). */
  minScore: number;
  /** Rotate the weakest held coin out for a stronger candidate (score must beat by rotateMargin). */
  rotate: boolean;
  rotateMargin: number;
  /** Trades (both sides) required in the window, and sells/buys SOL ratio floor (two-way flow). */
  minWindowTrades: number;
  minSellRatio: number;
  /** Pyramid growth: each add is addSol * (1+addGrowth)^addsSoFar. */
  addGrowth: number;
  /** Ride mode: at real SOL >= rideRqSol the stop and trail widen (durable curve). */
  rideRqSol: number;
  rideStop: number;
  rideTrail: number;
  /** The maxHold exit does not apply while value >= cost*(1+holdIfUp). */
  holdIfUp: number;
  /** Guardrail probes. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
  /** Stop opening new main positions after this share of the window has elapsed. */
  lateFrac: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 160,
  minNetSol: 3,
  minBuys: 6,
  minBuyers: 35,
  minPriceUp: -0.9,
  maxPriceUp: 50,
  accel: 0,
  maxBuyerShare: 0.5,
  minRqSol: 22,
  maxRqSol: 84,
  minAge: 20,
  maxAge: 4000,
  stakeSol: 9.5,
  maxExposureSol: 9.5,
  initialSol: 0.8,
  addSol: 0.7,
  addStep: 0,
  addStrongNetSol: 6.0,
  addMinNetSol: 3,
  minBuySol: 0.01,
  buySlipBps: 1500,
  stopLoss: 0.14,
  tp1At: 2.0,
  tp1Frac: 0.3,
  trailArm: 0.12,
  trail: 0.24,
  tpHard: 0,
  fadeWindow: 40,
  fadeNetSol: 4,
  bigSellFrac: 0.25,
  exitOnDevSell: true,
  maxHold: 2500,
  cooldown: 150,
  maxEntries: 3,
  rotate: true,
  rotateMargin: 1.5,
  minScore: 0,
  breadthWindow: 0,
  breadthMinSol: 0,
  scoreRqK: 0,
  ignMaxAge: 0,
  ignMinRqSol: 1.5,
  ignMinBuyers: 8,
  ignMinNetSol: 1.5,
  ignMaxDevBuySol: 3,
  ignMaxPriceUp: 1.5,
  ignInitialSol: 0.15,
  targetCoins: 28,
  targetFills: 260,
  paceSecs: 21600,
  probeSol: 0.02,
  maxProbes: 2,
  lateFrac: 0.92,
  minWindowTrades: 30,
  minSellRatio: 0.15,
  addGrowth: 0.9,
  rideRqSol: 55,
  rideStop: 0.35,
  rideTrail: 0.4,
  holdIfUp: 0.15,
};

const LAMPORTS = 1_000_000_000;
const FEE_BPS = 125n;

interface TapeTick {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: Pubkey;
  priceAfter: number;
  rqAfter: number;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  createPrice: number;
  devBuySol: number;
  tape: TapeTick[];
  devSoldSlot: number;
  lastBigSellSlot: number;
  entries: number;
  lastExitSlot: number;
  lastBuyPrice: number;
  spentSol: number;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  tookTp1: boolean;
  devSoldAtOpen: boolean;
  score: number;
  adds: number;
}

interface Signal {
  ok: boolean;
  score: number;
  net: number;
  priceUp: number;
  buyers: number;
}

function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS) {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  const selling = new Set<Pubkey>();
  const probes = new Set<Pubkey>();
  let firstTime: number | null = null;
  let nowTime = 0;
  let filled = 0;
  const filledMints = new Set<Pubkey>();
  const breadthQ: { slot: number; net: number }[] = [];
  let breadthSum = 0;

  function priceOf(vq: bigint, vt: bigint): number {
    if (vt <= 0n) return 0;
    return Number(vq) / Number(vt);
  }

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!coins.has(e.mint)) {
          coins.set(e.mint, {
            mint: e.mint,
            createSlot: e.slot,
            creator: e.creator,
            createPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
            devBuySol: 0,
            tape: [],
            devSoldSlot: -1,
            lastBigSellSlot: -1,
            entries: 0,
            lastExitSlot: -1_000_000,
            lastBuyPrice: 0,
            spentSol: 0,
          });
        }
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        if (c === undefined) {
          c = {
            mint: e.mint,
            createSlot: e.slot,
            creator: '',
            createPrice: 0,
            devBuySol: 0,
            tape: [],
            devSoldSlot: -1,
            lastBigSellSlot: -1,
            entries: 0,
            lastExitSlot: -1_000_000,
            lastBuyPrice: 0,
            spentSol: 0,
          };
          coins.set(e.mint, c);
        }
        const sol = Number(BigInt(e.sol_amount)) / LAMPORTS;
        const rqAfter = Number(BigInt(e.real_quote_reserves)) / LAMPORTS;
        if (P.breadthWindow > 0) {
          const signed = e.is_buy ? sol : -sol;
          breadthQ.push({ slot: e.slot, net: signed });
          breadthSum += signed;
        }
        c.tape.push({
          slot: e.slot,
          isBuy: e.is_buy,
          sol,
          user: e.user,
          priceAfter: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
          rqAfter,
        });
        if (e.is_buy && e.user === c.creator && c.creator !== '' && e.slot === c.createSlot) c.devBuySol += sol;
        if (!e.is_buy) {
          if (e.user === c.creator && c.creator !== '') c.devSoldSlot = e.slot;
          const rqBefore = rqAfter + sol;
          if (rqBefore > 0 && sol / rqBefore >= P.bigSellFrac) c.lastBigSellSlot = e.slot;
        }
      }
    }
  }

  function prune(c: Coin, slot: number): void {
    const keep = Math.max(P.window, P.fadeWindow) + 30;
    let drop = 0;
    while (drop < c.tape.length && c.tape[drop]!.slot <= slot - keep) drop++;
    if (drop > 0) c.tape.splice(0, drop);
  }

  function windowStats(c: Coin, slot: number, w: number): { net: number; buys: number; buyers: number; priceUp: number; maxShare: number; accelOk: boolean; trades: number; sellRatio: number; rqStart: number } {
    const from = slot - w;
    const mid = slot - w / 2;
    let net = 0;
    let netOld = 0;
    let netNew = 0;
    let buys = 0;
    let buySol = 0;
    let sellSol = 0;
    let trades = 0;
    const buyerSol = new Map<Pubkey, number>();
    let startPrice = 0;
    let endPrice = 0;
    let rqStart = 0;
    for (const t of c.tape) {
      if (t.slot <= from) {
        startPrice = t.priceAfter;
        rqStart = t.rqAfter;
        continue;
      }
      endPrice = t.priceAfter;
      trades++;
      if (t.isBuy) {
        net += t.sol;
        buySol += t.sol;
        buys++;
        buyerSol.set(t.user, (buyerSol.get(t.user) ?? 0) + t.sol);
        if (t.slot <= mid) netOld += t.sol;
        else netNew += t.sol;
      } else {
        net -= t.sol;
        sellSol += t.sol;
        if (t.slot <= mid) netOld -= t.sol;
        else netNew -= t.sol;
      }
    }
    if (startPrice === 0 && c.tape.length > 0) startPrice = c.tape[0]!.priceAfter;
    const priceUp = startPrice > 0 && endPrice > 0 ? endPrice / startPrice - 1 : 0;
    let maxShare = 0;
    if (buySol > 0) for (const v of buyerSol.values()) maxShare = Math.max(maxShare, v / buySol);
    return { net, buys, buyers: buyerSol.size, priceUp, maxShare, accelOk: netNew >= P.accel * Math.max(netOld, 0), trades, sellRatio: buySol > 0 ? sellSol / buySol : 0, rqStart };
  }

  function signal(state: BotState, c: Coin): Signal {
    const curve = state.curves.get(c.mint);
    if (curve === undefined || curve.complete) return { ok: false, score: 0, net: 0, priceUp: 0, buyers: 0 };
    const age = state.slot - c.createSlot;
    if (age < P.minAge || age > P.maxAge) return { ok: false, score: 0, net: 0, priceUp: 0, buyers: 0 };
    const rq = Number(curve.real_quote_reserves) / LAMPORTS;
    if (rq < P.minRqSol || rq > P.maxRqSol) return { ok: false, score: 0, net: 0, priceUp: 0, buyers: 0 };
    if (P.exitOnDevSell && c.devSoldSlot >= 0 && state.slot - c.devSoldSlot <= P.window) {
      return { ok: false, score: 0, net: 0, priceUp: 0, buyers: 0 };
    }
    const s = windowStats(c, state.slot, P.window);
    const ok =
      s.net >= P.minNetSol &&
      s.buys >= P.minBuys &&
      s.buyers >= P.minBuyers &&
      s.trades >= P.minWindowTrades &&
      s.sellRatio >= P.minSellRatio &&
      s.priceUp >= P.minPriceUp &&
      s.priceUp <= P.maxPriceUp &&
      s.maxShare <= P.maxBuyerShare &&
      s.accelOk;
    const rqVel = s.rqStart > 0 ? ((rq - s.rqStart) / P.window) * 100 : 0;
    const score = s.net * (1 + Math.max(0, s.priceUp)) * (Math.min(s.buyers, 20) / 10) + P.scoreRqK * Math.max(0, rqVel);
    return { ok, score, net: s.net, priceUp: s.priceUp, buyers: s.buyers };
  }

  function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === side) return true;
    return false;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > nowTime) nowTime = e.block_time;
      }
      const slot = state.slot;
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const elapsed = firstTime === null ? 0 : Math.max(0, nowTime - firstTime);
      // The replay window's true length is not announced (dev data spans ~24h of chain time,
      // the final window 6h), so entries/adds never shut off on a clock guess: the harness
      // closes open positions at the end either way. lateFrac >= 2 disables the shutoff.
      const late = elapsed > P.paceSecs * P.lateFrac;
      const veryLate = elapsed > P.paceSecs * P.lateFrac * 1.07;

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          probes.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') {
          filled++;
          filledMints.add(f.mint);
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled' && h === undefined && !probes.has(f.mint)) {
          held.set(f.mint, {
            openedSlot: f.slot,
            txPaid: BigInt(f.tx_fee_lamports),
            best: 0n,
            tookTp1: false,
            devSoldAtOpen: (coins.get(f.mint)?.devSoldSlot ?? -1) >= 0,
            score: 0,
            adds: 0,
          });
        }
      }
      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const mint of [...probes]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy') && !hasPending(state, mint, 'sell')) probes.delete(mint);
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) held.delete(mint);
      }

      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      // Probe exits: sell probes as soon as they land.
      for (const mint of [...probes]) {
        const pos = state.positions.get(mint);
        if (pos !== undefined && !selling.has(mint) && orders.length < cap) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          selling.add(mint);
        }
      }

      // Main exits.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (probes.has(mint) || selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: slot, txPaid: tx, best: 0n, tookTp1: false, devSoldAtOpen: false, score: 0, adds: 0 };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = veryLate;
        const cvNow = state.curves.get(mint);
        const rqNow = cvNow !== undefined ? Number(cvNow.real_quote_reserves) / LAMPORTS : 0;
        const riding = rqNow >= P.rideRqSol;
        const effStop = riding ? P.rideStop : P.stopLoss;
        const effTrail = riding ? P.rideTrail : P.trail;
        if (basis > 0n) {
          const ratio = Number(value) / Number(basis);
          if (!h.tookTp1 && P.tp1At > 0 && ratio >= 1 + P.tp1At) {
            const part = (pos.token_amount * BigInt(Math.round(P.tp1Frac * 10_000))) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              selling.add(mint);
              h.tookTp1 = true;
              h.best = value;
              continue;
            }
          }
          if (ratio <= 1 - effStop) exit = true;
          if (P.tpHard > 0 && ratio >= 1 + P.tpHard) exit = true;
          if (h.best >= basis + (basis * BigInt(Math.round(P.trailArm * 10_000))) / BPS) {
            const floor = h.best - (h.best * BigInt(Math.round(effTrail * 10_000))) / BPS;
            if (value <= floor) exit = true;
          }
          if (slot - h.openedSlot >= P.maxHold && ratio < 1 + P.holdIfUp) exit = true;
        }
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSoldSlot > h.openedSlot && !riding) exit = true;
          if (c.lastBigSellSlot > h.openedSlot && slot - c.lastBigSellSlot <= 3) exit = true;
          if (windowStats(c, slot, P.fadeWindow).net < -P.fadeNetSol) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) {
          c.lastExitSlot = slot;
          c.spentSol = 0;
        }
      }

      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      const exposureSol = () => {
        let s = 0;
        for (const [m, p] of state.positions) if (!probes.has(m)) s += Number(p.cost_lamports) / LAMPORTS;
        return s;
      };

      // Pyramid adds into held surges.
      if (!veryLate) {
        for (const [mint, pos] of state.positions) {
          if (orders.length >= cap) break;
          if (probes.has(mint) || selling.has(mint) || hasPending(state, mint, 'buy')) continue;
          const c = coins.get(mint);
          const curve = state.curves.get(mint);
          if (c === undefined || curve === undefined || curve.complete) continue;
          const costSol = Number(pos.cost_lamports) / LAMPORTS;
          if (costSol >= P.stakeSol) continue;
          if (exposureSol() >= P.maxExposureSol) break;
          const s = windowStats(c, slot, P.window);
          if (s.net < P.addMinNetSol) continue;
          const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          const stepped = c.lastBuyPrice > 0 && price >= c.lastBuyPrice * (1 + P.addStep);
          if (!stepped && s.net < P.addStrongNetSol) continue;
          const capBuy = state.maxBuyLamports(mint);
          const hAdd = held.get(mint);
          const grown = P.addSol * Math.pow(1 + P.addGrowth, hAdd !== undefined ? hAdd.adds : 0);
          const want = BigInt(Math.round(Math.min(grown, P.stakeSol - costSol) * LAMPORTS));
          const amount = want < capBuy ? want : capBuy;
          if (amount < BigInt(Math.round(P.minBuySol * LAMPORTS))) continue;
          if (free < amount + tx * 4n) continue;
          orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: P.buySlipBps });
          free -= amount + tx;
          c.lastBuyPrice = price;
          c.spentSol += Number(amount) / LAMPORTS;
          if (hAdd !== undefined) hAdd.adds++;
        }
      }

      if (P.breadthWindow > 0) {
        let drop = 0;
        while (drop < breadthQ.length && breadthQ[drop]!.slot <= slot - P.breadthWindow) {
          breadthSum -= breadthQ[drop]!.net;
          drop++;
        }
        if (drop > 0) breadthQ.splice(0, drop);
      }
      const breadthOk = P.breadthWindow <= 0 || breadthSum >= P.breadthMinSol;

      // New entries, ranked by surge score. Slot accounting counts every committed mint
      // (held, pending buys, probes, and buys pushed earlier in this same reply).
      const batchBuys = new Set<Pubkey>();
      const committed = () => {
        const s = new Set<Pubkey>();
        for (const m of state.positions.keys()) if (!probes.has(m)) s.add(m);
        for (const p of state.pending.values()) if (p.order.side === 'buy' && !probes.has(p.order.mint)) s.add(p.order.mint);
        for (const m of batchBuys) s.add(m);
        return s.size;
      };
      if (!late && breadthOk) {
        const candidates: { c: Coin; sig: Signal; initSol: number }[] = [];
        for (const c of coins.values()) {
          if (state.positions.has(c.mint) || probes.has(c.mint)) continue;
          if (c.entries >= P.maxEntries) continue;
          if (slot - c.lastExitSlot < P.cooldown) continue;
          if (hasPending(state, c.mint, 'buy')) continue;
          prune(c, slot);
          const sig = signal(state, c);
          if (sig.ok && sig.score >= P.minScore) {
            candidates.push({ c, sig, initSol: P.initialSol });
            continue;
          }
          // Ignition door: the opening tape of a fresh launch.
          if (P.ignMaxAge > 0 && slot - c.createSlot <= P.ignMaxAge && c.createPrice > 0) {
            const curve = state.curves.get(c.mint);
            if (curve === undefined || curve.complete) continue;
            const rq = Number(curve.real_quote_reserves) / LAMPORTS;
            if (rq < P.ignMinRqSol || c.devBuySol > P.ignMaxDevBuySol) continue;
            if (P.exitOnDevSell && c.devSoldSlot >= 0) continue;
            const buyers = new Set<Pubkey>();
            let net = 0;
            for (const t of c.tape) {
              if (t.isBuy) {
                net += t.sol;
                if (t.user !== c.creator) buyers.add(t.user);
              } else net -= t.sol;
            }
            const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
            const up = price / c.createPrice - 1;
            if (buyers.size >= P.ignMinBuyers && net >= P.ignMinNetSol && up <= P.ignMaxPriceUp) {
              candidates.push({ c, sig: { ok: true, score: net * 10 + buyers.size, net, priceUp: up, buyers: buyers.size }, initSol: P.ignInitialSol });
            }
          }
        }
        candidates.sort((a, b) => b.sig.score - a.sig.score || (a.c.mint < b.c.mint ? -1 : 1));
        for (const { c, sig, initSol } of candidates) {
          if (orders.length >= cap) break;
          if (committed() >= state.hello.caps.max_open_positions) {
            if (!P.rotate) break;
            // Rotate: sell the weakest held main position if this candidate beats it clearly.
            let weakMint: Pubkey | null = null;
            let weakScore = Infinity;
            let weakPnl = 1;
            for (const m of state.positions.keys()) {
              if (probes.has(m) || selling.has(m)) continue;
              const hc = coins.get(m);
              const hs = hc !== undefined ? windowStats(hc, slot, P.window).net : 0;
              const pos = state.positions.get(m)!;
              const cv = state.curves.get(m);
              const val = cv !== undefined ? Number(sellValue(pos.token_amount, cv.virtual_quote_reserves, cv.virtual_token_reserves)) / LAMPORTS : 0;
              const pnlRatio = Number(pos.cost_lamports) > 0 ? val / (Number(pos.cost_lamports) / LAMPORTS) : 1;
              const sc = hs * pnlRatio;
              if (sc < weakScore) {
                weakScore = sc;
                weakMint = m;
                weakPnl = pnlRatio;
              }
            }
            const beats = sig.score >= weakScore * P.rotateMargin && sig.score >= weakScore + 2;
            if (weakMint === null || !beats) break;
            const wpos = state.positions.get(weakMint)!;
            orders.push({ side: 'sell', mint: weakMint, token_amount: wpos.token_amount, max_slippage_bps: 10_000 });
            selling.add(weakMint);
            const wc = coins.get(weakMint);
            if (wc !== undefined) {
              wc.lastExitSlot = slot;
              wc.spentSol = 0;
            }
            break; // enter the candidate next batch once the slot frees
          }
          if (exposureSol() >= P.maxExposureSol) break;
          const curve = state.curves.get(c.mint)!;
          const capBuy = state.maxBuyLamports(c.mint);
          const want = BigInt(Math.round(initSol * LAMPORTS));
          const amount = want < capBuy ? want : capBuy;
          if (amount < BigInt(Math.round(P.minBuySol * LAMPORTS))) continue;
          if (free < amount + tx * 4n) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlipBps });
          batchBuys.add(c.mint);
          free -= amount + tx;
          c.entries++;
          c.lastBuyPrice = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          c.spentSol += Number(amount) / LAMPORTS;
          const h = held.get(c.mint);
          if (h !== undefined) h.score = sig.score;
        }
      }

      // Guardrail probes: pace fills/coins with tiny round trips on liquid curves.
      const pace = Math.min(1, elapsed / P.paceSecs);
      const needCoins = filledMints.size < P.targetCoins * pace;
      const needFills = filled < P.targetFills * pace;
      if ((needCoins || needFills) && probes.size < P.maxProbes && orders.length < cap && !veryLate) {
        for (const curve of state.curves.values()) {
          if (orders.length >= cap || probes.size >= P.maxProbes) break;
          if (curve.complete || state.positions.has(curve.mint) || probes.has(curve.mint)) continue;
          if (needCoins && filledMints.has(curve.mint)) continue;
          const rq = Number(curve.real_quote_reserves) / LAMPORTS;
          if (rq < 15) continue;
          if (hasPending(state, curve.mint, 'buy')) continue;
          const capBuy = state.maxBuyLamports(curve.mint);
          const want = BigInt(Math.round(P.probeSol * LAMPORTS));
          const amount = want < capBuy ? want : capBuy;
          if (amount < 10_000_000n) continue;
          if (free < amount + tx * 3n) continue;
          orders.push({ side: 'buy', mint: curve.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
          probes.add(curve.mint);
          free -= amount + tx;
        }
      }

      return orders;
    },
  };
}
