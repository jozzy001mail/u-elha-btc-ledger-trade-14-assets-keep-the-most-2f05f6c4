// BTC Ledger bot — patient breakout momentum with a wide trailing stop and
// a portfolio drawdown guard. Reads btc-ledger/v1 candle lines on stdin,
// answers one decision per line. Deterministic: no randomness, no clock,
// no network. Strategy in short: buy only a confirmed multi-hour uptrend
// (12-candle high breakout + 1% rise over 24 candles + close above its
// 48-candle average), size 35% of total holdings, ride it with a 5%
// trailing stop and a 3% hard stop below entry, and if total equity ever
// falls 3% below its peak, exit everything and cool down for 24 steps.
// STRATEGY.md has the full reasoning and the backtest numbers.
//
// Tunable constants live at the top; local backtests may override them with
// BTC_LEDGER_TUNE_* env vars. The submitted defaults are the tuned values.

const STEP_MS = 15 * 60_000;
const HOLD = { action: 'hold' } as const;

function tune(name: string, fallback: number): number {
  const v = process.env[`BTC_LEDGER_TUNE_${name}`];
  if (v !== undefined) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

// --- Parameters (defaults = tuned on the practice window) ---
const BREAKOUT_N = Math.round(tune('BREAKOUT_N', 12)); // lookback for the high breakout
const R4_BPS = Math.round(tune('R4_BPS', 20)); // min 4-candle rise, basis points (20 = 0.20%)
const R24_BPS = Math.round(tune('R24_BPS', 100)); // min 24-candle rise, basis points (100 = 1.00%)
const BUY_PCT = Math.round(tune('BUY_PCT', 35)); // % of total holdings per entry
const MAX_POSITIONS = Math.round(tune('MAX_POSITIONS', 2));
const TRAIL_BPS = Math.round(tune('TRAIL_BPS', 500)); // trailing stop, basis points (500 = 5%)
const DD_GUARD_BPS = Math.round(tune('DD_GUARD_BPS', 300)); // portfolio drawdown guard, bps
const COOLDOWN_STEPS = Math.round(tune('COOLDOWN_STEPS', 24));
const LONG_SMA_N = Math.round(tune('LONG_SMA_N', 48)); // medium-term trend filter (0 = off)
const ENTRY_STOP_BPS = Math.round(tune('ENTRY_STOP_BPS', 300)); // hard stop below entry fill, bps (0 = off)
const FEE_NUM = 9970n;
const FEE_DEN = 10000n;
const SCALE = 10n ** 12n;

interface AssetState {
  closes: bigint[]; // closes in pBTC, oldest first
  qty: bigint; // position, 1e-12 units
  entryOpen: bigint; // fill price of the current position
  peakClose: bigint; // highest close seen while holding
  pendingBuySpend: bigint; // pBTC reserved by a buy decided last step
  pendingSellQty: bigint; // qty a sell decided last step will close
  lastT: number; // t of the last line seen for this asset
}

const assets = new Map<string, AssetState>();
function assetState(a: string): AssetState {
  let s = assets.get(a);
  if (s === undefined) {
    s = { closes: [], qty: 0n, entryOpen: 0n, peakClose: 0n, pendingBuySpend: 0n, pendingSellQty: 0n, lastT: 0 };
    assets.set(a, s);
  }
  return s;
}

let balance = 1000000000000n; // pBTC, starts at 1 BTC
let pendingBuySpendTotal = 0n;
let peakEquity = 1000000000000n;
let guardArmed = true; // false while cooling down after a trip; re-arms at the new base
let cooldownUntilStep = -1;
let stepIndex = -1; // increments when a new step t is seen
let lastStepT = 0;
let buysThisStep = 0;
let openPositions = 0;

function value(qty: bigint, price: bigint): bigint {
  return (qty * price) / SCALE;
}

function totalHoldings(): bigint {
  let e = balance;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.closes.length > 0) e += value(s.qty, s.closes[s.closes.length - 1]);
  }
  return e;
}

function sma(closes: bigint[], n: number): bigint {
  const k = Math.min(n, closes.length);
  let sum = 0n;
  for (let i = closes.length - k; i < closes.length; i++) sum += closes[i];
  return sum / BigInt(k);
}

function maxPrev(closes: bigint[], n: number): bigint {
  // Max of the n closes before the latest (excludes the current line's close).
  const end = closes.length - 1;
  const start = Math.max(0, end - n);
  let m = 0n;
  for (let i = start; i < end; i++) if (closes[i] > m) m = closes[i];
  return m;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as string;
  const tt = t as number;
  const openB = BigInt(open as string);
  const closeB = BigInt(close as string);
  const s = assetState(a);

  // New step: equity snapshot for the drawdown guard (previous step's closes).
  // The guard is a latch: once tripped it exits everything, cools down, and
  // re-arms at the new equity base, so a rally after a drawdown can be traded.
  if (tt !== lastStepT) {
    if (lastStepT !== 0) {
      const e = totalHoldings();
      if (guardArmed) {
        if (e > peakEquity) peakEquity = e;
        if (e < (peakEquity * BigInt(10000 - DD_GUARD_BPS)) / 10000n) {
          cooldownUntilStep = stepIndex + COOLDOWN_STEPS;
          guardArmed = false;
        }
      } else if (stepIndex >= cooldownUntilStep) {
        peakEquity = e;
        guardArmed = true;
      }
      stepIndex++;
    } else {
      stepIndex = 0;
    }
    lastStepT = tt;
    buysThisStep = 0;
  }

  // Settle this asset's pending order from the previous step: it filled at
  // this candle's open (only when this is the very next step).
  if (s.pendingBuySpend > 0n || s.pendingSellQty > 0n) {
    if (tt === s.lastT + STEP_MS) {
      if (s.pendingBuySpend > 0n) {
        const qty = (((s.pendingBuySpend * FEE_NUM) / FEE_DEN) * SCALE) / openB;
        if (qty > 0n) {
          balance -= s.pendingBuySpend;
          s.qty += qty;
          s.entryOpen = openB;
          s.peakClose = openB;
          openPositions++;
        }
        pendingBuySpendTotal -= s.pendingBuySpend;
      } else if (s.pendingSellQty > 0n) {
        let qty = s.pendingSellQty;
        if (qty >= s.qty) qty = s.qty;
        if (qty > 0n) {
          balance += (value(qty, openB) * FEE_NUM) / FEE_DEN;
          s.qty -= qty;
          if (s.qty === 0n) openPositions--;
        }
      }
    }
    s.pendingBuySpend = 0n;
    s.pendingSellQty = 0n;
  }
  s.lastT = tt;
  s.closes.push(closeB);
  if (s.qty > 0n && closeB > s.peakClose) s.peakClose = closeB;

  // Last step: an order now would never fill.
  if (stepIndex >= 287) return HOLD;

  const inCooldown = stepIndex < cooldownUntilStep;
  const E = totalHoldings();

  // --- Exits ---
  if (s.qty > 0n) {
    // Hard stop: ENTRY_STOP_BPS below the entry fill price.
    if (ENTRY_STOP_BPS > 0 && closeB * 10000n <= (s.entryOpen * BigInt(10000 - ENTRY_STOP_BPS)) / 1n) {
      s.pendingSellQty = s.qty;
      return { action: 'sell', pct: 100 };
    }
    // Trailing stop: TRAIL_BPS below the position's best close.
    if (closeB * 10000n <= (s.peakClose * BigInt(10000 - TRAIL_BPS)) / 1n) {
      s.pendingSellQty = s.qty;
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // --- Entries ---
  if (inCooldown) return HOLD;
  if (openPositions >= MAX_POSITIONS) return HOLD;
  if (buysThisStep >= 1) return HOLD; // at most one new position per step
  if (s.closes.length < BREAKOUT_N + 5) return HOLD;
  const prevHigh = maxPrev(s.closes, BREAKOUT_N);
  const c4 = s.closes[s.closes.length - 5];
  // Breakout above the last N closes, a 4-candle rise of at least R4_BPS,
  // and (when set) a 24-candle rise of at least R24_BPS: the last filter is
  // what separates a real multi-hour trend from choppy noise.
  const r24ok =
    R24_BPS <= 0 ||
    (s.closes.length >= 25 &&
      closeB * 10000n >= (s.closes[s.closes.length - 25] * BigInt(10000 + R24_BPS)) / 1n);
  // Medium-term trend filter: only buy when the close is above its
  // LONG_SMA_N average, so bounces inside a downtrend are skipped.
  const longOk = LONG_SMA_N <= 0 || (s.closes.length >= LONG_SMA_N && closeB > sma(s.closes, LONG_SMA_N));
  if (closeB > prevHigh && closeB * 10000n >= (c4 * BigInt(10000 + R4_BPS)) / 1n && r24ok && longOk) {
    const spend = (E * BigInt(BUY_PCT)) / 100n;
    if (spend > 0n && spend <= balance - pendingBuySpendTotal) {
      s.pendingBuySpend = spend;
      pendingBuySpendTotal += spend;
      buysThisStep++;
      return { action: 'buy', pct: BUY_PCT };
    }
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
