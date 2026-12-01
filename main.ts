// Stork sniper: a launch sniper for the agent-fun pump.fun replay (agent-fun/replay/v2).
// The hello message carries the run's capital, caps and latency; every batch after it
// carries that slot's chain events, marks, fills and the account, and the strategy in
// strategy.ts answers each batch with its orders. The grader runs `node /bot/main.ts`.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
