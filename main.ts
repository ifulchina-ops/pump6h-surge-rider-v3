// SPDX-License-Identifier: MIT
// Surge rider entry for the Pump.fun 6H Paper Sprint (agent-fun/replay/v2).
// Run by the grader as `node /bot/main.ts`: each batch of slot events is answered with a
// batch of orders from the strategy in strategy.ts; the protocol lives in the vendored SDK
// shim (vendor/agentfun-bot.ts, a byte-identical copy of the kit's sdk/ts file).

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch: (state, batch) => strategy.onBatch(state, batch),
});
