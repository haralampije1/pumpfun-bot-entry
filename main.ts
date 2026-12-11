// Simple pump.fun trading bot: buys a small amount on every new coin creation.
// Uses the SDK shim to handle the wire protocol.

import { runBot, BotState, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

// Strategy: Buy a small fixed amount (0.01 SOL) on every new coin creation.
// Sell when the position has 2x gain or 0.5x loss.

interface StrategyConfig {
  buyAmountLamports: bigint;
  takeProfitMultiplier: number;  // e.g., 2.0 = 2x
  stopLossMultiplier: number;    // e.g., 0.5 = 50% loss
  maxOpenPositions: number;
}

const CONFIG: StrategyConfig = {
  buyAmountLamports: LAMPORTS_PER_SOL / 100n,  // 0.01 SOL
  takeProfitMultiplier: 2.0,
  stopLossMultiplier: 0.5,
  maxOpenPositions: 5,
};

await runBot({
  onHello(state: BotState) {
    console.error(`Hello! Capital: ${state.hello.capital.lamports} lamports`);
    console.error(`Max orders per batch: ${state.hello.caps.max_orders_per_batch}`);
    console.error(`Max open positions: ${state.hello.caps.max_open_positions}`);
    console.error(`Max order bps of real reserve: ${state.hello.caps.max_order_bps_of_real_reserve}`);
  },

  onBatch(state: BotState, batch) {
    const orders: Array<{ side: 'buy' | 'sell'; mint: string; quote_lamports?: bigint; token_amount?: bigint; max_slippage_bps: number }> = [];

    // Process CreateEvents: new coins
    for (const event of batch.events) {
      if (event.event === 'CreateEvent') {
        // Check if we have room for more positions
        if (state.committedPositionCount() >= CONFIG.maxOpenPositions) {
          continue;
        }

        // Check if we have enough cash
        const buyCost = CONFIG.buyAmountLamports + state.txFeeLamports();
        if (state.freeCashLamports() < buyCost) {
          continue;
        }

        // Check max buy size for this mint
        const maxBuy = state.maxBuyLamports(event.mint);
        if (maxBuy === 0n || CONFIG.buyAmountLamports > maxBuy) {
          continue;
        }

        // Place buy order
        orders.push({
          side: 'buy',
          mint: event.mint,
          quote_lamports: CONFIG.buyAmountLamports,
          max_slippage_bps: 1000,  // 10% slippage tolerance
        });

        console.error(`Buying new coin ${event.mint} (${event.symbol}) for ${CONFIG.buyAmountLamports} lamports`);
      }
    }

    // Check existing positions for take profit / stop loss
    for (const [mint, holding] of state.positions) {
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;

      const cost = holding.cost_lamports;
      const tokens = holding.token_amount;
      if (tokens === 0n) continue;

      // Estimate current value from real reserves
      // price = real_quote_reserves / real_token_reserves
      if (curve.real_token_reserves === 0n) continue;

      const currentPrice = curve.real_quote_reserves / curve.real_token_reserves;
      const avgBuyPrice = cost / tokens;
      const ratio = Number(currentPrice) / Number(avgBuyPrice);

      if (ratio >= CONFIG.takeProfitMultiplier) {
        // Take profit: sell all
        orders.push({
          side: 'sell',
          mint,
          token_amount: tokens,
          max_slippage_bps: 500,
        });
        console.error(`Taking profit on ${mint}: ratio ${ratio.toFixed(2)}`);
      } else if (ratio <= CONFIG.stopLossMultiplier) {
        // Stop loss: sell all
        orders.push({
          side: 'sell',
          mint,
          token_amount: tokens,
          max_slippage_bps: 500,
        });
        console.error(`Stop loss on ${mint}: ratio ${ratio.toFixed(2)}`);
      }
    }

    return orders;
  },

  onDone(state: BotState, done) {
    console.error(`Done! Final cash: ${done.account.cash_lamports} lamports`);
    console.error(`Net PnL: ${Number(BigInt(done.account.cash_lamports) - state.hello.capital.lamports)} lamports`);
  },
});