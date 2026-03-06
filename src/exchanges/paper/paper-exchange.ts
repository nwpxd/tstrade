import { Decimal } from 'decimal.js';
import type { IExchange } from '../exchange.interface.js';
import type { ExchangeType, OHLCV, OrderRequest, OrderResult } from '../../core/types.js';
import { createLogger } from '../../core/logger.js';

const log = createLogger('paper');

export class PaperExchange implements IExchange {
  get type(): ExchangeType {
    return this._realExchange.type;
  }

  readonly isLive = false;

  private readonly _realExchange: IExchange;
  private _cash: number;
  private _orderSeq = 0;

  constructor(realExchange: IExchange, initialCash: number) {
    this._realExchange = realExchange;
    this._cash = initialCash;
  }

  // ── Lifecycle – delegate ──

  async connect(): Promise<void> {
    await this._realExchange.connect();
    log.info('Paper exchange connected (initial cash: %d)', this._cash);
  }

  async close(): Promise<void> {
    await this._realExchange.close();
  }

  // ── Market Data – delegate ──

  fetchOHLCV(symbol: string, timeframe: string, limit?: number): Promise<OHLCV[] | null> {
    return this._realExchange.fetchOHLCV(symbol, timeframe, limit);
  }

  fetchOHLCVHistory(symbol: string, timeframe: string, sinceMs: number): Promise<OHLCV[] | null> {
    return this._realExchange.fetchOHLCVHistory(symbol, timeframe, sinceMs);
  }

  fetchPrice(symbol: string): Promise<number | null> {
    return this._realExchange.fetchPrice(symbol);
  }

  fetchSpread(symbol: string): Promise<number | null> {
    return this._realExchange.fetchSpread(symbol);
  }

  // ── Orders – simulated ──

  async submitOrder(order: OrderRequest): Promise<OrderResult | null> {
    const price = await this._realExchange.fetchPrice(order.symbol);
    if (price === null) {
      log.warn({ symbol: order.symbol }, 'Cannot simulate order – price unavailable');
      return null;
    }

    const qty = order.quantity.toNumber();
    const fillPrice = new Decimal(price);
    const cost = qty * price;

    if (order.side.toString() === 'BUY') {
      if (cost > this._cash) {
        log.warn({ cost, cash: this._cash }, 'Paper order rejected – insufficient cash');
        return {
          id: this._nextId(),
          symbol: order.symbol,
          side: order.side,
          quantity: order.quantity,
          fillPrice,
          status: 'rejected',
          timestamp: new Date(),
        };
      }
      this._cash -= cost;
    } else {
      this._cash += cost;
    }

    const result: OrderResult = {
      id: this._nextId(),
      symbol: order.symbol,
      side: order.side,
      quantity: order.quantity,
      fillPrice,
      status: 'filled',
      timestamp: new Date(),
    };

    log.info(
      { id: result.id, symbol: result.symbol, side: order.side, qty, price, cash: this._cash },
      'Paper order filled',
    );

    return result;
  }

  async cancelOrder(_orderId: string, _symbol: string): Promise<boolean> {
    // Paper exchange: nothing to cancel on the exchange side
    return true;
  }

  async fetchBalance(): Promise<Record<string, number> | null> {
    return { USD: this._cash };
  }

  // ── Validation – delegate ──

  validateOrder(symbol: string, quantity: number, price: number): { valid: boolean; reason: string } {
    return this._realExchange.validateOrder(symbol, quantity, price);
  }

  getMinNotional(symbol: string): number {
    return this._realExchange.getMinNotional(symbol);
  }

  getStepSize(symbol: string): number {
    return this._realExchange.getStepSize(symbol);
  }

  // ── Private ──

  private _nextId(): string {
    this._orderSeq += 1;
    return `paper-${this._orderSeq}`;
  }
}
