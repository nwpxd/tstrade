import {
  ExchangeType,
  SignalAction,
  MarketRegime,
} from '../../core/types.js';
import type { Signal } from '../../core/types.js';
import type { IStrategy, StrategyContext } from '../strategy.interface.js';
import { createLogger } from '../../core/logger.js';

const log = createLogger('copy-trading');

const DEFAULT_MIN_TRADE_SIZE = 50;
const DEFAULT_MAX_DELAY = 300; // seconds

export interface WhaleActivity {
  wallet: string;
  action: 'buy' | 'sell';
  tokenId: string;
  size: number;
  price: number;
  timestamp: number; // epoch ms
  historicalAccuracy?: number; // 0-1, optional track record
}

function hold(reason: string): Signal {
  return {
    action: SignalAction.HOLD,
    score: 0,
    reason,
    atr: 0,
    regime: MarketRegime.UNKNOWN,
    htfTrend: 'neutral',
  };
}

export class CopyTradingStrategy implements IStrategy {
  readonly name = 'copy-trading';
  readonly exchange = ExchangeType.POLYMARKET;

  evaluate(context: StrategyContext): Signal {
    const { config } = context;

    const polyConfig = config.polymarket;
    const copyConfig = polyConfig?.copyTrading;
    const trackedWallets = copyConfig?.wallets ?? [];
    const minTradeSize = copyConfig?.minTradeSize ?? DEFAULT_MIN_TRADE_SIZE;
    const maxDelay = copyConfig?.maxDelay ?? DEFAULT_MAX_DELAY;

    if (trackedWallets.length === 0) {
      return hold('no wallets configured for copy trading');
    }

    // ── Extract whale activity from context metadata ──
    // The engine is expected to inject whale activity into context
    const whaleActivities = (
      (context as unknown as Record<string, unknown>)['whaleActivity'] as
        | WhaleActivity[]
        | undefined
    ) ?? [];

    if (whaleActivities.length === 0) {
      return hold('no whale activity detected');
    }

    const now = Date.now();
    const trackedSet = new Set(trackedWallets.map((w) => w.toLowerCase()));

    // ── Filter relevant whale trades ──
    const relevantTrades = whaleActivities.filter((activity) => {
      // Must be from a tracked wallet
      if (!trackedSet.has(activity.wallet.toLowerCase())) return false;

      // Must be for the current symbol/token
      if (activity.tokenId !== context.symbol) return false;

      // Must meet minimum trade size
      if (activity.size < minTradeSize) return false;

      // Must be recent enough
      const ageSec = (now - activity.timestamp) / 1000;
      if (ageSec > maxDelay) return false;

      return true;
    });

    if (relevantTrades.length === 0) {
      return hold('no relevant whale trades for this market');
    }

    // ── Aggregate signals from whale trades ──
    let buyScore = 0;
    let sellScore = 0;
    const reasons: string[] = [];

    for (const trade of relevantTrades) {
      let tradeScore = 0;

      // 1. Size factor: larger trades = stronger signal (up to 0.4)
      const sizeFactor = Math.min(0.4, (trade.size / (minTradeSize * 10)) * 0.4);
      tradeScore += sizeFactor;

      // 2. Recency factor: more recent = stronger signal (up to 0.3)
      const ageSec = (now - trade.timestamp) / 1000;
      const recencyFactor = 0.3 * (1 - ageSec / maxDelay);
      tradeScore += Math.max(0, recencyFactor);

      // 3. Whale accuracy factor: better track record = more weight (up to 0.3)
      const accuracy = trade.historicalAccuracy ?? 0.5;
      const accuracyFactor = 0.3 * accuracy;
      tradeScore += accuracyFactor;

      if (trade.action === 'buy') {
        buyScore += tradeScore;
        reasons.push(
          `whale ${trade.wallet.slice(0, 8)}.. bought ${trade.size} @ ${trade.price.toFixed(3)} (${ageSec.toFixed(0)}s ago)`,
        );
      } else {
        sellScore += tradeScore;
        reasons.push(
          `whale ${trade.wallet.slice(0, 8)}.. sold ${trade.size} @ ${trade.price.toFixed(3)} (${ageSec.toFixed(0)}s ago)`,
        );
      }
    }

    // ── Determine final action ──
    const netScore = buyScore - sellScore;
    const absScore = Math.min(1, Math.abs(netScore));
    let action: SignalAction;

    if (netScore > 0.2) {
      action = SignalAction.BUY;
      log.info(
        { buyScore: buyScore.toFixed(3), sellScore: sellScore.toFixed(3), trades: relevantTrades.length },
        'BUY copy signal: %s',
        reasons.join('; '),
      );
    } else if (netScore < -0.2) {
      action = SignalAction.SELL;
      log.info(
        { buyScore: buyScore.toFixed(3), sellScore: sellScore.toFixed(3), trades: relevantTrades.length },
        'SELL copy signal: %s',
        reasons.join('; '),
      );
    } else {
      action = SignalAction.HOLD;
    }

    return {
      action,
      score: absScore,
      reason: `${action} net=${netScore.toFixed(3)} buys=${buyScore.toFixed(3)} sells=${sellScore.toFixed(3)} | ${reasons.join('; ')}`,
      atr: 0,
      regime: MarketRegime.UNKNOWN,
      htfTrend: 'neutral',
      metadata: {
        buyScore,
        sellScore,
        netScore,
        tradeCount: relevantTrades.length,
        wallets: relevantTrades.map((t) => t.wallet.slice(0, 8)),
      },
    };
  }
}
