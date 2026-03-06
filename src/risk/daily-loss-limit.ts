import { Decimal } from 'decimal.js';
import { createLogger } from '../core/logger.js';

const log = createLogger('daily-loss');

export class DailyLossLimit {
  private _capital: number;
  private _maxLossRatio: number;
  private _dailyPnl: Decimal = new Decimal(0);

  constructor(capital: number, maxLossRatio: number) {
    this._capital = capital;
    this._maxLossRatio = maxLossRatio;
  }

  get dailyPnl(): Decimal {
    return this._dailyPnl;
  }

  record(pnl: Decimal): void {
    this._dailyPnl = this._dailyPnl.plus(pnl);
    if (this.isHit()) {
      log.error(
        { dailyPnl: this._dailyPnl.toNumber(), limit: this._capital * this._maxLossRatio },
        'Daily loss limit HIT',
      );
    }
  }

  isHit(): boolean {
    const limit = new Decimal(this._capital).mul(new Decimal(String(this._maxLossRatio)));
    return this._dailyPnl.lt(limit.neg());
  }

  reset(): void {
    this._dailyPnl = new Decimal(0);
  }
}
