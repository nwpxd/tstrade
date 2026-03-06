import { Decimal } from 'decimal.js';
import type { Position } from '../core/types.js';
import { CircuitBreaker } from './circuit-breaker.js';
import { checkCorrelation } from './correlation-guard.js';
import { DailyLossLimit } from './daily-loss-limit.js';
import { positionSizeAtr } from './position-sizer.js';

export interface RiskManagerConfig {
  circuitBreaker: { maxConsecutive: number; pauseHours: number };
  correlationGuard: { maxCorrelated: number };
  dailyLossLimit: { capital: number; maxLossRatio: number };
}

export interface CanTradeResult {
  allowed: boolean;
  reason: string;
}

export class RiskManager {
  readonly circuitBreaker: CircuitBreaker;
  readonly dailyLossLimit: DailyLossLimit;
  private _maxCorrelated: number;

  constructor(config: RiskManagerConfig) {
    this.circuitBreaker = new CircuitBreaker(
      config.circuitBreaker.maxConsecutive,
      config.circuitBreaker.pauseHours,
    );
    this.dailyLossLimit = new DailyLossLimit(
      config.dailyLossLimit.capital,
      config.dailyLossLimit.maxLossRatio,
    );
    this._maxCorrelated = config.correlationGuard.maxCorrelated;
  }

  canTrade(
    symbol: string,
    positions: Map<string, Position>,
    config?: { maxPositions?: number },
  ): CanTradeResult {
    // 1. Circuit breaker
    if (this.circuitBreaker.isPaused()) {
      return {
        allowed: false,
        reason: `Circuit breaker active (${this.circuitBreaker.remainingPause} remaining)`,
      };
    }

    // 2. Daily loss limit
    if (this.dailyLossLimit.isHit()) {
      return {
        allowed: false,
        reason: `Daily loss limit hit (PnL: ${this.dailyLossLimit.dailyPnl.toFixed(2)})`,
      };
    }

    // 3. Max positions
    if (config?.maxPositions !== undefined && positions.size >= config.maxPositions) {
      return {
        allowed: false,
        reason: `Max positions reached (${positions.size}/${config.maxPositions})`,
      };
    }

    // 4. Already holding this symbol
    if (positions.has(symbol)) {
      return { allowed: false, reason: `Already holding ${symbol}` };
    }

    // 5. Correlation guard
    if (!checkCorrelation(symbol, positions, this._maxCorrelated)) {
      return {
        allowed: false,
        reason: `Correlation limit reached (max ${this._maxCorrelated} correlated alts)`,
      };
    }

    return { allowed: true, reason: 'OK' };
  }

  calculateSize(
    cash: Decimal,
    riskUsd: number,
    atrValue: number,
    price: number,
    config?: { atrSlMult?: number },
  ): Decimal | null {
    return positionSizeAtr(cash, riskUsd, atrValue, price, config?.atrSlMult);
  }
}
