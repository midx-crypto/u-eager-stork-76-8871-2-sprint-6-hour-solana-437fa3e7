# Stork sniper

A launch sniper for make.fun's "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot"
bounty. It trades 10 SOL of paper money on a replay of Solana memecoin (pump.fun
bonding-curve) data. Nothing is traded for real.

## Idea

Most new curves die within minutes, so the bot only buys launches in their first few
slots, in tiny stakes, across many coins, and only when the opening tape passes a rug
filter (creator hasn't sold, creator's own buy is small, a handful of real buyers, no
big early sells, price hasn't already run away, recent net flow is positive). Winners
are ridden with a trailing stop after banking half at +40%; losers are cut at -8% and
no position is held longer than 40 slots.

## What I measured

Baselines graded with the kit's official grader on the dev window:

| bot | net PnL | max drawdown | guardrails |
| --- | --- | --- | --- |
| pilot momentum | -9.49 SOL | 95.9% | not met |
| pilot reversion | -4.07 SOL | 50.2% | not met |
| pilot sniper | -0.46 SOL | 5.1% | met |
| equal-weight | -0.02 SOL | 0.9% | not met (5 coins) |

The sniper shape survives but caps winners at +15% against -12% losers at a ~13% win
rate, which cannot pay. This bot keeps the shape and makes the payoff asymmetric
(partial take-profit at +40%, trailing stop, -8% hard stop), then sweeps the exit
and filter knobs on the dev window with the kit's local sim port and confirms the
winner with the official `grade-local`, including `--stress`.

## Run it

```sh
node main.ts
```

Grade it with the kit (from inside the unpacked kit):

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```
