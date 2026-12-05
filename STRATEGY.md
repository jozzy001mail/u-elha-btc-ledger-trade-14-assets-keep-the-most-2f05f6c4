# STRATEGY.md — BTC Ledger bot

## Goal

Maximise `final BTC × (1 − worst drawdown)` over 288 fifteen-minute candles
of ETH, SOL and RAY quoted in BTC, starting from 1 BTC of paper money, with
a 0.3% fee per trade and a minimum trade of 20% of total holdings. At least
one filled trade is required to be prize-eligible.

## The core observation

The score is a product: final BTC times one minus the worst drawdown. A bot
that churns loses twice — fees eat the final BTC, and every whipsaw deepens
the drawdown. The 1-candle momentum baseline proves it: 440 trades on the
practice window, final 0.788 BTC, score 0.621. The winning shape is the
opposite: **trade rarely, only into confirmed multi-hour uptrends, and let
a wide trailing stop do the work.**

## Entries — only confirmed trends

For each asset, on its candle line, buy 35% of total holdings when ALL of
these hold:

1. **Breakout** — the close is above the highest close of the previous
   12 candles.
2. **Short momentum** — the close is at least 0.2% above the close 4
   candles ago.
3. **Medium momentum** — the close is at least 1% above the close 24
   candles ago (6 hours). This is the filter that separates a real trend
   from choppy noise: in flat chop the 24-candle return oscillates around
   zero, so it almost never fires there.
4. **Trend filter** — the close is above its 48-candle (12-hour) average,
   so bounces inside a downtrend are skipped.

Plus discipline: at most 2 positions open, at most 1 new position per step,
and the spend must fit the BTC balance after reserving pending buys. No
order is placed on the last step (it could never fill).

## Exits — let winners run, cut losers fast

- **Hard stop:** sell 100% if the close falls 3% below the entry fill price.
- **Trailing stop:** sell 100% if the close falls 5% below the position's
  best close since entry. The wide trail is deliberate: in a real rally the
  asset breathes, and a tight stop shakes the bot out mid-trend.

## Portfolio drawdown guard

Total equity is tracked every step (BTC balance + positions at latest
closes). If equity falls 3% below its peak, the bot exits everything and
cools down for 24 steps, then re-arms at the new equity base — so a rally
after a drawdown can still be traded instead of being locked out.

## Internal ledger

The bot mirrors the house ledger itself: it tracks the BTC balance,
positions, and pending orders, applying fills at the next candle's open
with the 0.3% fee, so every sizing decision uses true total holdings.
All arithmetic on prices and amounts is exact BigInt; no floats touch
money. The bot is fully deterministic — no randomness, no clock, no
network — so its two grading runs agree line for line.

## Backtest (practice window, 1–4 Dec 2026)

Run against the kit's practice dataset with a simulator that replicates
the house ledger exactly (fills at next open, 0.3% fee, end-of-window
close-out, score floored once at the end):

| Bot | Score (BTC) | Final (BTC) | Worst DD | Trades |
| --- | --- | --- | --- | --- |
| This bot | **1.0546** | 1.0594 | 0.46% | 2 |
| Hold (never trades) | 1.0000 | 1.0000 | 0.00% | 0 (ineligible) |
| 1-candle momentum baseline | 0.6209 | 0.7880 | 21.20% | 440 |

Robustness checks on sub-windows of the same data: choppy first two days
0.9826 (1 trade), rally day 1.0304 (2 trades), time-reversed window
0.9914 (2 trades). The parameters were chosen for a wide plateau, not a
spike: score stays 1.03–1.055 across trailing stops of 400–800 bps,
24-candle thresholds of 80–200 bps, and breakout lookbacks of 8–24.

## Honest caveat

The practice window is three days of one market regime; the final window
(11–14 Dec) is different days and may not contain a rally like the
practice one. If it stays flat, this bot trades once or twice and scores
near 1.0. Its edge is capturing a real trend when one appears while
keeping the downside bounded in chop or decline.
