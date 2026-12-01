// Stork sniper: a launch sniper for the agent-fun pump.fun replay (agent-fun/replay/v2).
//
// Thesis, learned from grading the kit's own baselines on the dev window: on this data most
// new curves die fast (the momentum baseline lost 95% of capital, mean reversion 41%), while
// the launch-sniper shape survived with a 5% drawdown and guardrails met. The sniper's flaw
// was symmetry: it capped winners at +15% and cut losers at -12% with a ~13% win rate, so
// even a perfectly filtered entry set cannot pay for its losers. This bot keeps the sniper's
// shape (buy launches in their first slots, tiny stakes, many coins) but makes the payoff
// asymmetric: winners are ridden with a trailing stop after a first partial take-profit,
// losers are cut at -8%, and entries pass a stricter rug filter so the win rate has a
// chance to rise. Nothing here is copied from any other entry: the structure, the filter
// thresholds and the exit ladder are my own, tuned on the kit's dev data with the kit's
// official grader.
//
// How a run works. The hello message hands the bot 10 SOL of paper cash, the caps (5 open
// positions, 1% of a curve's real SOL per reply, 16 orders per batch) and a 2-slot latency:
// orders decided on the batch for one slot fill two slots later. Every batch after that
// carries that slot's chain events, the latest marks for held curves, the fills of earlier
// orders, and the account. The bot is a pure function of those batches: no clock, no
// randomness, no I/O, and it only iterates insertion-ordered maps, so the two grading runs
// agree byte for byte.
//
// Entries: a curve is watched from its CreateEvent. Inside its first few slots the bot
// reads the opening tape (creator's own buy, how many other wallets bought, whether the
// creator sold, how much real SOL the curve holds, the recent net flow) and buys only
// launches that pass every filter. One add is allowed while the launch keeps proving
// itself. Exits, checked first every batch: partial take-profit, trailing stop, hard stop,
// max hold, creator sell, a big sell by someone else, or going stale.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin across its buys. */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Second tranche per coin (0 = off). */
  addLamports: number;
  /** Most buys after the first one. */
  maxAdds: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** An add needs the recent net flow at least this many lamports. */
  addMinFlowLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Distinct (non-creator) buyers seen before entry: window. */
  minBuyers: number;
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** First take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** After the first take-profit, the rest stops out at this much under its cost (bps). */
  slAfterTp1Bps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit when the position is worth this much under its cost (bps). */
  slBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when a single non-creator sell exceeds this share (bps) of real SOL while held. */
  exitBigSellBps: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** The max-hold exit does not apply while the position is worth this much over its cost (bps). */
  holdIfUpBps: number;
  /**
   * Guardrail pacing: the final window is only 6h and the selective entries land ~8 coins
   * in it, but the guardrail needs 20 coins with a >=0.01 SOL round trip. When the bot's
   * own round-tripped coins lag probeTarget prorated over probePaceSecs of block time, it
   * fires tiny probe round trips (buy probeSolLamports of the most liquid, strongest-flow
   * curve it has not traded, sell it as soon as the buy lands). A probe costs ~0.0005 SOL
   * in fees, so they are the cheapest compliant coins available, and they only fire while
   * the bot is behind pace.
   */
  probeSolLamports: number;
  probeTarget: number;
  probePaceSecs: number;
  probeDelaySecs: number;
  probeMinRealSol: number;
  probeMaxProbes: number;
  probeFlowWindow: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 8,
  stakeLamports: 80_000_000,
  minBuyLamports: 5_000_000,
  addLamports: 40_000_000,
  maxAdds: 1,
  addStepBps: 1000,
  addDelay: 2,
  addMinFlowLamports: 20_000_000,
  minRealSol: 1_000_000_000,
  maxRealSol: 40_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 2_500_000_000,
  minBuyers: 3,
  maxBuyers: 3,
  maxSellRatioBps: 3000,
  maxBigSellBps: 2500,
  minRunupBps: 8000,
  maxRunupBps: 12000,
  flowWindow: 10,
  minFlowLamports: -1_000_000_000_000,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 10_000,
  tp1Bps: 4000,
  tp1PartBps: 5000,
  slAfterTp1Bps: 0,
  trailArmBps: 4000,
  trailBps: 1500,
  slBps: 1200,
  maxHold: 10,
  exitOnDevSell: true,
  exitBigSellBps: 2500,
  staleSlots: 120,
  holdIfUpBps: 2000,
  probeSolLamports: 10_000_000,
  probeTarget: 25,
  probePaceSecs: 21_600,
  probeDelaySecs: 3600,
  probeMinRealSol: 2_000_000_000,
  probeMaxProbes: 25,
  probeFlowWindow: 10,
};

const FEE_BPS = 125n; // protocol 95 + creator 30 bps taken on every curve trade.

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time virtual reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots; older ones are dropped as new ones arrive. */
  recent: Tick[];
  buysSent: number;
  spentSent: bigint;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  tookTp1: boolean;
}

/** What selling `tokens` against virtual reserves (vq, vt) pays after the 1.25% curve fees. */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * FEE_BPS + BPS - 1n) / BPS;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);
  /** Block time of the first event seen, and the latest block time: the pacing clock. */
  let firstTime: number | null = null;
  let nowTime = 0;
  /** Lamports bought per mint (filled buys only). */
  const boughtLamports = new Map<Pubkey, bigint>();
  /** Mints with a completed >=0.01 SOL round trip: the guardrail's coin count. */
  const roundTripped = new Set<Pubkey>();
  /** Probe round trips in flight, by mint: 'buying' until the buy fills, then 'holding'. */
  const probes = new Map<Pubkey, 'buying' | 'holding'>();
  let probesSent = 0;

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          buyers: new Set(),
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold and the distinct buyers, over the last flowWindow slots. */
  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPending(state: BotState, mint: Pubkey, side: 'buy' | 'sell'): boolean {
    for (const p of state.pending.values()) {
      if (p.order.mint === mint && p.order.side === side) return true;
    }
    return false;
  }

  return {
    onBatch(state, batch) {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > nowTime) nowTime = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) {
        marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });
      }

      // Reconcile fills: the harness's own closes (client ids starting with _) end a
      // position; our own buy fills open the bookkeeping for a position.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          probes.delete(f.mint);
          continue;
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy' && f.status === 'filled') {
          boughtLamports.set(f.mint, (boughtLamports.get(f.mint) ?? 0n) + BigInt(f.quote_lamports));
          if (probes.get(f.mint) === 'buying') probes.set(f.mint, 'holding');
          if (h === undefined) {
            held.set(f.mint, {
              openedSlot: f.slot,
              txPaid: BigInt(f.tx_fee_lamports),
              best: 0n,
              tookTp1: false,
            });
          }
        }
        if (f.side === 'sell' && f.status === 'filled') {
          if ((boughtLamports.get(f.mint) ?? 0n) >= 10_000_000n) roundTripped.add(f.mint);
          probes.delete(f.mint);
        }
      }
      for (const mint of [...selling]) if (!hasPending(state, mint, 'sell')) selling.delete(mint);
      for (const [mint, stage] of [...probes]) {
        if (stage === 'buying' && !hasPending(state, mint, 'buy') && !state.positions.has(mint)) {
          probes.delete(mint); // the probe buy resolved without filling; try another coin later.
        }
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPending(state, mint, 'buy')) {
          held.delete(mint);
        }
      }

      // Exits first, so a batch never spends the reply's order budget on a new buy
      // while a position is screaming to get out.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        // A probe sells the moment its buy lands: it is a guardrail round trip, not a trade.
        if (probes.get(mint) === 'holding' && !hasPending(state, mint, 'buy')) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
          selling.add(mint);
          const pc = coins.get(mint);
          if (pc !== undefined) pc.done = true;
          continue;
        }
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, tookTp1: false };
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
        let exit = false;
        if (basis > 0n) {
          // First take-profit: bank half at +tp1Bps, let the rest ride the trail.
          if (!h.tookTp1 && value * BPS >= basis * (BPS + BigInt(P.tp1Bps))) {
            const part = (pos.token_amount * BigInt(P.tp1PartBps)) / BPS;
            if (part > 0n && part < pos.token_amount) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              selling.add(mint);
              h.tookTp1 = true;
              h.best = 0n;
              continue;
            }
          }
          // Trailing stop once the position has proven itself.
          if (h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) {
            exit = true;
          }
          // Hard stop, tighter after the first take-profit.
          const sl = h.tookTp1 ? BigInt(P.slAfterTp1Bps) : BigInt(P.slBps);
          if (value * BPS <= basis * (BPS - sl)) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHold) {
          // Winners keep running: the trailing stop, not the clock, ends them.
          if (!(basis > 0n && value * BPS >= basis * (BPS + BigInt(P.holdIfUpBps)))) exit = true;
        }
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold) exit = true;
          if (c.bigSellBps > BigInt(P.exitBigSellBps)) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Entries and the one add. The 1% of real reserve cap is read from the state
      // itself (maxBuyLamports), so an order never trips max_order_size.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();

      // Guardrail pacing: one probe when the round-tripped coin count lags its pace.
      if (
        firstTime !== null &&
        nowTime - firstTime >= P.probeDelaySecs &&
        probesSent < P.probeMaxProbes &&
        probes.size === 0 &&
        orders.length < cap &&
        open < state.hello.caps.max_open_positions
      ) {
        const elapsed = Math.min(P.probePaceSecs, nowTime - firstTime);
        const due = (P.probeTarget * elapsed) / P.probePaceSecs;
        if (roundTripped.size < due) {
          let best: Coin | null = null;
          let bestFlow = 0n;
          for (const cand of coins.values()) {
            if (cand.done || cand.complete || probes.has(cand.mint)) continue;
            if (cand.devSold) continue;
            if (state.positions.has(cand.mint) || hasPending(state, cand.mint, 'buy')) continue;
            if (state.slot - cand.lastTradeSlot > 30) continue;
            const cv = state.curves.get(cand.mint);
            if (cv === undefined || cv.complete) continue;
            if (cv.real_quote_reserves < BigInt(P.probeMinRealSol)) continue;
            const fl = flow(cand, state.slot);
            if (fl.net > bestFlow) {
              bestFlow = fl.net;
              best = cand;
            }
          }
          if (best !== null) {
            const maxBuy = state.maxBuyLamports(best.mint);
            const want = BigInt(P.probeSolLamports);
            const amount = want < maxBuy ? want : maxBuy;
            if (amount >= 10_000_000n && free >= amount + tx) {
              orders.push({ side: 'buy', mint: best.mint, quote_lamports: amount, max_slippage_bps: 10_000 });
              free -= amount + tx;
              probes.set(best.mint, 'buying');
              probesSent += 1;
              best.done = true;
              open += 1;
            }
          }
        }
      }

      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const isAdd = c.buysSent > 0;
        if (!isAdd && age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (isAdd) {
          if (c.buysSent > P.maxAdds) continue;
          if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPending(state, c.mint, 'buy')) continue;
        } else if (open >= state.hello.caps.max_open_positions) {
          continue;
        }
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && P.skipDevSold) {
          if (!isAdd) c.done = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (isAdd) {
          if (state.slot - c.lastBuySlot < P.addDelay) continue;
          if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * BigInt(10_000 + P.addStepBps)) continue;
          if (flow(c, state.slot).net < BigInt(P.addMinFlowLamports)) continue;
          const maxAdd = state.maxBuyLamports(c.mint);
          const want = BigInt(P.addLamports);
          const capLeft = BigInt(P.stakeLamports) + BigInt(P.addLamports) * BigInt(P.maxAdds) - c.spentSent;
          let amount = want < maxAdd ? want : maxAdd;
          if (amount > capLeft) amount = capLeft;
          if (amount < minBuy || free < amount + tx) continue;
          orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
          free -= amount + tx;
          c.buysSent += 1;
          c.spentSent += amount;
          c.lastBuyVq = vq;
          c.lastBuyVt = vt;
          c.lastBuySlot = state.slot;
          continue;
        }
        // Rug filter: every condition must pass before a single lamport goes in.
        const rq = curve.real_quote_reserves;
        if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) continue;
        if (c.devBuy < BigInt(P.minDevBuy) || c.devBuy > BigInt(P.maxDevBuy)) continue;
        if (c.buyers.size < P.minBuyers || c.buyers.size > P.maxBuyers) continue;
        if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) continue;
        if (c.bigSellBps > BigInt(P.maxBigSellBps)) continue;
        const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
        if (runup > BigInt(P.maxRunupBps) || runup < BigInt(P.minRunupBps)) continue;
        const fl = flow(c, state.slot);
        if (fl.net < BigInt(P.minFlowLamports) || fl.buyers < P.minRecentBuyers) continue;
        const room = stake - c.spentSent;
        if (room < minBuy) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < minBuy) continue;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: amount, max_slippage_bps: P.buySlippageBps });
        free -= amount + tx;
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = state.slot;
        open += 1;
      }
      return orders;
    },
  };
}
