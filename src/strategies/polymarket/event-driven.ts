import {
  ExchangeType,
  SignalAction,
  MarketRegime,
} from '../../core/types.js';
import type { Signal, PolymarketCondition } from '../../core/types.js';
import type { IStrategy, StrategyContext } from '../strategy.interface.js';
import { createLogger } from '../../core/logger.js';

const log = createLogger('event-driven');

// Default thresholds
const DEFAULT_MIN_VOLUME = 10_000;
const DEFAULT_MIN_LIQUIDITY = 5_000;
const UNDERVALUED_YES_THRESHOLD = 0.20;
const OVERVALUED_YES_THRESHOLD = 0.80;
const VOLUME_SPIKE_MULTIPLIER = 3.0;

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

export class EventDrivenStrategy implements IStrategy {
  readonly name = 'event-driven';
  readonly exchange = ExchangeType.POLYMARKET;

  evaluate(context: StrategyContext): Signal {
    const { config, marketInfo } = context;

    if (!marketInfo) {
      return hold('no market info available');
    }

    const polyConfig = config.polymarket;
    const minVolume = polyConfig?.minVolume ?? DEFAULT_MIN_VOLUME;
    const minLiquidity = polyConfig?.minLiquidity ?? DEFAULT_MIN_LIQUIDITY;

    // ── Filter: active market ──
    if (!marketInfo.active) {
      return hold('market is not active');
    }

    // ── Filter: minimum volume ──
    if (marketInfo.volume < minVolume) {
      return hold(`volume ${marketInfo.volume} below minimum ${minVolume}`);
    }

    // ── Filter: minimum liquidity ──
    if (marketInfo.liquidity < minLiquidity) {
      return hold(`liquidity ${marketInfo.liquidity} below minimum ${minLiquidity}`);
    }

    // ── Find YES token price ──
    const yesToken = marketInfo.tokens.find((t) => t.side === 'YES');
    if (!yesToken) {
      return hold('no YES token found');
    }

    const yesPrice = yesToken.price.toNumber();

    // ── Calculate edge score ──
    let score = 0;
    const reasons: string[] = [];

    // Undervalued YES: price < 0.20 with decent volume suggests potential upside
    if (yesPrice < UNDERVALUED_YES_THRESHOLD) {
      const priceEdge = (UNDERVALUED_YES_THRESHOLD - yesPrice) / UNDERVALUED_YES_THRESHOLD;
      score += priceEdge * 0.4; // Max 0.4 from price divergence
      reasons.push(`undervalued YES at ${yesPrice.toFixed(3)}`);
    }

    // Overvalued YES: price > 0.80 suggests buying NO (or selling YES)
    if (yesPrice > OVERVALUED_YES_THRESHOLD) {
      const priceEdge = (yesPrice - OVERVALUED_YES_THRESHOLD) / (1 - OVERVALUED_YES_THRESHOLD);
      score -= priceEdge * 0.4; // Negative = SELL signal
      reasons.push(`overvalued YES at ${yesPrice.toFixed(3)}`);
    }

    // Volume spike detection
    const volumeSpike = this._detectVolumeSpike(marketInfo);
    if (volumeSpike > VOLUME_SPIKE_MULTIPLIER) {
      const spikeFactor = Math.min(0.3, (volumeSpike - VOLUME_SPIKE_MULTIPLIER) * 0.05);
      // Volume spikes amplify existing signals
      if (score > 0) {
        score += spikeFactor;
        reasons.push(`volume spike ${volumeSpike.toFixed(1)}x`);
      } else if (score < 0) {
        score -= spikeFactor;
        reasons.push(`volume spike ${volumeSpike.toFixed(1)}x (bearish)`);
      } else {
        // Neutral price zone but high volume — slight bullish lean
        score += spikeFactor * 0.5;
        reasons.push(`volume spike ${volumeSpike.toFixed(1)}x (neutral zone)`);
      }
    }

    // Liquidity confidence boost
    if (marketInfo.liquidity > minLiquidity * 5) {
      const liqBoost = Math.min(0.15, (marketInfo.liquidity / (minLiquidity * 20)) * 0.15);
      score += score > 0 ? liqBoost : score < 0 ? -liqBoost : 0;
      reasons.push(`high liquidity ${marketInfo.liquidity.toFixed(0)}`);
    }

    // Time decay: markets close to resolution are riskier
    const hoursToEnd = this._hoursUntilEnd(marketInfo);
    if (hoursToEnd > 0 && hoursToEnd < 24) {
      score *= 0.5; // Reduce confidence near expiry
      reasons.push(`near expiry (${hoursToEnd.toFixed(0)}h)`);
    }

    // Clamp score to [-1, 1]
    score = Math.max(-1, Math.min(1, score));

    // ── Determine action ──
    let action: SignalAction;
    const reason = reasons.length > 0 ? reasons.join(', ') : 'no edge detected';

    if (score > 0.5) {
      action = SignalAction.BUY;
      log.info(
        { question: marketInfo.question.slice(0, 60), score, yesPrice },
        'BUY signal: %s',
        reason,
      );
    } else if (score < -0.5) {
      action = SignalAction.SELL;
      log.info(
        { question: marketInfo.question.slice(0, 60), score, yesPrice },
        'SELL signal: %s',
        reason,
      );
    } else {
      action = SignalAction.HOLD;
    }

    return {
      action,
      score,
      reason: `${action} score=${score.toFixed(3)} yesPrice=${yesPrice.toFixed(3)} ${reason}`,
      atr: 0,
      regime: MarketRegime.UNKNOWN,
      htfTrend: 'neutral',
      metadata: {
        yesPrice,
        volume: marketInfo.volume,
        liquidity: marketInfo.liquidity,
        category: marketInfo.category,
        hoursToEnd: this._hoursUntilEnd(marketInfo),
        question: marketInfo.question,
      },
    };
  }

  // ── Private Helpers ──

  private _detectVolumeSpike(market: PolymarketCondition): number {
    // Without historical data, estimate based on volume/liquidity ratio.
    // A healthy market has volume roughly proportional to liquidity.
    // A spike is when volume far exceeds what liquidity would suggest.
    if (market.liquidity <= 0) return 0;

    const volumeToLiquidity = market.volume / market.liquidity;
    // Baseline: volume ~ 2x liquidity is normal
    const baseline = 2.0;
    return volumeToLiquidity / baseline;
  }

  private _hoursUntilEnd(market: PolymarketCondition): number {
    const now = Date.now();
    const endMs = market.endDate.getTime();
    if (endMs <= 0) return Infinity; // No end date set

    return Math.max(0, (endMs - now) / (1000 * 60 * 60));
  }
}
