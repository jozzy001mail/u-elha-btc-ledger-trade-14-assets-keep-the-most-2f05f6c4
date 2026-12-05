# BTC Ledger Bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/jozzy001mail/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/jozzy001mail/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the [BTC Ledger bounty](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) ($50: 1st $30, 2nd $14, 3rd $6). It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute candles, scored on final BTC × (1 − worst drawdown).

## Strategy

Patient breakout momentum: buy only a confirmed multi-hour uptrend (12-candle high breakout + 1% rise over 24 candles + close above its 48-candle average), 35% of total holdings per entry, max 2 positions. Ride winners with a 5% trailing stop and a 3% hard stop below entry; if total equity falls 3% below its peak, exit everything and cool down. See [STRATEGY.md](STRATEGY.md) for the full reasoning and backtest numbers.

Practice-window backtest (exact house ledger rules): **score 1.0546 BTC, final 1.0594 BTC, worst drawdown 0.46%, 2 trades** — vs 0.6209 for the 1-candle momentum baseline and 1.0000 for never trading.

## Run it

```sh
node main.ts
```

Reads `btc-ledger/v1` candle lines on stdin (one JSON object per line) and writes exactly one decision per line on stdout (`{"action":"hold"}` or `{"action":"buy","pct":N}` / `{"action":"sell","pct":N}`). Node 22+ runs the TypeScript directly; no dependencies, no network, deterministic.
