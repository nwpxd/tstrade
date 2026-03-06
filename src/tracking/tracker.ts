import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import type { TradeRecord } from '../core/types.js';
import { ExchangeType } from '../core/types.js';
import { createLogger } from '../core/logger.js';

const log = createLogger('tracker');
const TRADES_FILE = 'logs/trades.json';

export class Tracker {
  private _trades: TradeRecord[] = [];

  constructor() {
    this._load();
  }

  get trades(): readonly TradeRecord[] {
    return this._trades;
  }

  get totalTrades(): number {
    return this._trades.length;
  }

  get winRate(): number {
    if (this._trades.length === 0) return 0;
    const wins = this._trades.filter((t) => t.pnl > 0).length;
    return wins / this._trades.length;
  }

  get totalPnl(): number {
    return this._trades.reduce((sum, t) => sum + t.pnl, 0);
  }

  record(
    symbol: string,
    entry: number,
    exitPrice: number,
    pnl: number,
    reason: string,
    exchange: ExchangeType = ExchangeType.BINANCE,
  ): void {
    const record: TradeRecord = {
      time: new Date().toISOString(),
      symbol,
      exchange,
      entry,
      exit: exitPrice,
      pnl,
      reason,
    };

    this._trades.push(record);
    this._save();

    log.info(
      { symbol, entry, exit: exitPrice, pnl: pnl.toFixed(2), reason },
      'Trade recorded',
    );
  }

  private _save(): void {
    try {
      mkdirSync('logs', { recursive: true });
      writeFileSync(TRADES_FILE, JSON.stringify(this._trades, null, 2));
    } catch (err) {
      log.error({ err }, 'Failed to save trades');
    }
  }

  private _load(): void {
    try {
      if (!existsSync(TRADES_FILE)) return;
      const raw = readFileSync(TRADES_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        this._trades = parsed;
        log.info({ count: this._trades.length }, 'Loaded trade history');
      }
    } catch (err) {
      log.error({ err }, 'Failed to load trades');
    }
  }
}
