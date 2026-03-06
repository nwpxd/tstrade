import {
  ExchangeType,
  SignalAction,
  MarketRegime,
} from '../../core/types.js';
import type { Signal } from '../../core/types.js';
import type { IStrategy, StrategyContext } from '../strategy.interface.js';
import { createLogger } from '../../core/logger.js';

const log = createLogger('market-making');

const DEFAULT_SPREAD_TARGET = 0.03;
const DEFAULT_MAX_INVENTORY = 200;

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

export class MarketMakingStrategy implements IStrategy {
  readonly name = 'market-making';
  readonly exchange = ExchangeType.POLYMARKET;

  evaluate(context: StrategyContext): Signal {
    const { config, orderBook, marketInfo } = context;

    if (!orderBook) {
      return hold('no order book available');
    }

    if (!orderBook.bids.length || !orderBook.asks.length) {
      return hold('order book has no bids or asks');
    }

    const polyConfig = config.polymarket;
    const mmConfig = polyConfig?.marketMaking;
    const spreadTarget = mmConfig?.spreadTarget ?? DEFAULT_SPREAD_TARGET;
    const maxInventory = mmConfig?.maxInventory ?? DEFAULT_MAX_INVENTORY;

    // ── Calculate midpoint and spread ──
    const bestBid = orderBook.bids[0].price.toNumber();
    const bestAsk = orderBook.asks[0].price.toNumber();
    const midpoint = (bestBid + bestAsk) / 2;
    const currentSpread = bestAsk - bestBid;

    if (currentSpread <= 0) {
      return hold('invalid spread (ask <= bid)');
    }

    // ── Check if spread is wide enough to be profitable ──
    if (currentSpread <= spreadTarget) {
      return hold(
        `spread ${currentSpread.toFixed(4)} <= target ${spreadTarget.toFixed(4)}, no opportunity`,
      );
    }

    // ── Calculate suggested bid/ask prices ──
    const suggestedBid = midpoint - spreadTarget / 2;
    const suggestedAsk = midpoint + spreadTarget / 2;

    // ── Score components ──
    let score = 0;
    const reasons: string[] = [];

    // 1. Spread width opportunity: wider spread = higher score
    const spreadEdge = (currentSpread - spreadTarget) / currentSpread;
    score += spreadEdge * 0.4;
    reasons.push(`spread ${currentSpread.toFixed(4)} (edge ${(spreadEdge * 100).toFixed(1)}%)`);

    // 2. Liquidity depth: deeper books are safer to market-make in
    const bidDepth = orderBook.bids.reduce(
      (sum, lvl) => sum + lvl.size.toNumber(),
      0,
    );
    const askDepth = orderBook.asks.reduce(
      (sum, lvl) => sum + lvl.size.toNumber(),
      0,
    );
    const totalDepth = bidDepth + askDepth;

    if (totalDepth > 0) {
      const depthScore = Math.min(0.3, totalDepth / 1000 * 0.3);
      score += depthScore;
      reasons.push(`depth ${totalDepth.toFixed(0)}`);
    }

    // 3. Bid/ask imbalance: large imbalance signals directional risk
    const imbalance =
      totalDepth > 0 ? (bidDepth - askDepth) / totalDepth : 0;
    const absImbalance = Math.abs(imbalance);

    if (absImbalance > 0.5) {
      // Heavy imbalance reduces confidence
      score *= 1 - (absImbalance - 0.5);
      reasons.push(
        `imbalance ${(imbalance * 100).toFixed(1)}% (${imbalance > 0 ? 'bid-heavy' : 'ask-heavy'})`,
      );
    }

    // Clamp score to [0, 1]
    score = Math.max(0, Math.min(1, score));

    // ── Inventory management ──
    // Check current position size from metadata if available
    const currentInventory =
      (context as unknown as Record<string, unknown>)['inventorySize'] as number | undefined ?? 0;

    if (Math.abs(currentInventory) >= maxInventory) {
      // Need to reduce inventory, signal in the opposite direction
      const action =
        currentInventory > 0 ? SignalAction.SELL : SignalAction.BUY;
      const reason = `inventory ${currentInventory} exceeds max ${maxInventory}, reducing`;
      log.info({ currentInventory, maxInventory }, reason);

      return {
        action,
        score: 0.8,
        reason,
        atr: 0,
        regime: MarketRegime.UNKNOWN,
        htfTrend: 'neutral',
        metadata: {
          midpoint,
          currentSpread,
          suggestedBid,
          suggestedAsk,
          bidDepth,
          askDepth,
          imbalance,
          inventoryReduction: true,
        },
      };
    }

    // ── Determine action ──
    // Market making emits BUY to place the bid side
    // In practice both sides would be placed; we signal the primary side
    let action: SignalAction;

    if (score > 0.3) {
      // Opportunity exists — decide side based on imbalance
      if (imbalance > 0.2) {
        // More bids than asks: safer to place asks (SELL)
        action = SignalAction.SELL;
        reasons.push('bid-heavy → placing ask');
      } else if (imbalance < -0.2) {
        // More asks than bids: safer to place bids (BUY)
        action = SignalAction.BUY;
        reasons.push('ask-heavy → placing bid');
      } else {
        // Balanced: default to BUY (place bid first)
        action = SignalAction.BUY;
        reasons.push('balanced → placing bid');
      }

      log.info(
        {
          midpoint: midpoint.toFixed(4),
          spread: currentSpread.toFixed(4),
          score: score.toFixed(3),
          question: marketInfo?.question?.slice(0, 60) ?? context.symbol,
        },
        '%s signal: %s',
        action,
        reasons.join(', '),
      );
    } else {
      action = SignalAction.HOLD;
    }

    return {
      action,
      score,
      reason: `${action} score=${score.toFixed(3)} mid=${midpoint.toFixed(4)} spread=${currentSpread.toFixed(4)} ${reasons.join(', ')}`,
      atr: 0,
      regime: MarketRegime.UNKNOWN,
      htfTrend: 'neutral',
      metadata: {
        midpoint,
        currentSpread,
        suggestedBid,
        suggestedAsk,
        bidDepth,
        askDepth,
        imbalance,
        question: marketInfo?.question,
      },
    };
  }
}
