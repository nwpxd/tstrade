import { createLogger } from '../core/logger.js';

const log = createLogger('circuit-breaker');

export class CircuitBreaker {
  private _maxConsecutive: number;
  private _pauseHours: number;
  private _consecutiveStops = 0;
  private _pausedUntil: Date | null = null;

  constructor(maxConsecutive: number = 3, pauseHours: number = 4) {
    this._maxConsecutive = maxConsecutive;
    this._pauseHours = pauseHours;
  }

  get consecutiveStops(): number {
    return this._consecutiveStops;
  }

  recordStopLoss(): void {
    this._consecutiveStops += 1;
    log.warn(
      { consecutiveStops: this._consecutiveStops, max: this._maxConsecutive },
      'Stop loss recorded',
    );
    if (this._consecutiveStops >= this._maxConsecutive) {
      this._pausedUntil = new Date(Date.now() + this._pauseHours * 3600_000);
      log.error(
        { remaining: this.remainingPause, pauseHours: this._pauseHours },
        'Circuit breaker TRIPPED',
      );
    }
  }

  recordWin(): void {
    this._consecutiveStops = 0;
  }

  isPaused(): boolean {
    if (this._pausedUntil === null) return false;
    if (new Date() >= this._pausedUntil) {
      this._pausedUntil = null;
      this._consecutiveStops = 0;
      log.info('Circuit breaker pause expired - trading resumed');
      return false;
    }
    return true;
  }

  /** Returns remaining pause time in "2h30m" format, or empty string. */
  get remainingPause(): string {
    if (this._pausedUntil === null) return '';
    const diffMs = this._pausedUntil.getTime() - Date.now();
    if (diffMs <= 0) return '';
    const totalMinutes = Math.ceil(diffMs / 60_000);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0 && minutes > 0) return `${hours}h${minutes}m`;
    if (hours > 0) return `${hours}h`;
    return `${minutes}m`;
  }

  reset(): void {
    this._consecutiveStops = 0;
    this._pausedUntil = null;
  }
}
