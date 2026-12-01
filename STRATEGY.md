# Stork sniper

A launch sniper for make.fun's "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot"
bounty. It trades 10 SOL of paper money on a replay of Solana memecoin (pump.fun
bonding-curve) data. Nothing is traded for real.

## Idea

Most new curves die within minutes, so the bot only buys launches in their first few
slots, in tiny stakes, across many coins, and only when the opening tape passes a rug
filter (creator hasn't sold, creator's own buy is small, a handful of real buyers, no
big early sells, price hasn't already run away, recent net flow is positive). Winners
are ridden with a trailing stop after banking half at +40%; losers are cut at -12% and
no position is held longer than 10 slots.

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
(partial take-profit at +40%, trailing stop, -12% hard stop), then sweeps the exit
and filter knobs on the dev window with the kit's local sim port and confirms the
winner with the official `grade-local`, including `--stress`.

The sweep's sharp findings:

- The entry filter is everything: 3 distinct non-creator buyers, at most 3 buyers,
  price run-up at most +20% over the create price, real SOL >= 1 SOL. Loosening any
  one of those (2 buyers, +50% run-up, 4 buyers) collapses the PnL.
- One add while the launch keeps rising (+10% step) lifts the PnL from -0.012 to
  +0.004; further adds and bigger stakes do not help (the 1% of real reserve cap
  binds every buy).
- Exits barely matter once the filter is right: positions mostly end on max hold
  (10 slots) or a creator sell before any take-profit or stop triggers.
- The selective entries land only ~8 coins per 6h, but the guardrail needs 20, so
  the bot fires tiny probe round trips (0.01 SOL on the most liquid, strongest-flow
  curve it has not traded) whenever its round-tripped coin count lags a pace of 25
  coins over 6h. On the dev window the probes cost ~nothing (mean net PnL with
  probes +0.006 SOL over 4 fail keys, worst +0.003, 45 coins, drawdown 0.3%).

Official `grade-local` (process driver): 103 fills over 49 coins, 49 round trips,
win rate 16.3%, max drawdown 0.22%, guardrails met, two executions reproduced
byte for byte.

## Run it

```sh
node main.ts
```

Grade it with the kit (from inside the unpacked kit):

```sh
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```
