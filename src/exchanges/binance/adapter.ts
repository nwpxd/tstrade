import ccxt, { type Exchange, type Market } from 'ccxt';
import { Decimal } from 'decimal.js';
import type { IExchange } from '../exchange.interface.js';
import {
  ExchangeType,
  OrderType,
  Side,
  type AppConfig,
  type OHLCV,
  type OrderRequest,
  type OrderResult,
} from '../../core/types.js';
import { createLogger, orderLogger } from '../../core/logger.js';

const log = createLogger('binance');

export class BinanceAdapter implements IExchange {
  readonly type = ExchangeType.BINANCE;
  readonly isLive: boolean;

  private _exchange: Exchange | null = null;
  private _marketsInfo: Record<string, Market> = {};
  private readonly _apiKey: string;
  private readonly _secret: string;
  private readonly _config: AppConfig;

  constructor(apiKey: string, secret: string, isLive: boolean, config: AppConfig) {
    this._apiKey = apiKey;
    this._secret = secret;
    this.isLive = isLive;
    this._config = config;
  }

  // ── Lifecycle ──

  async connect(): Promise<void> {
    const opts: Record<string, unknown> = {
      enableRateLimit: true,
      options: { adjustForTimeDifference: true },
    };

    if (this._apiKey && this._secret) {
      opts.apiKey = this._apiKey;
      opts.secret = this._secret;
    }

    this._exchange = new ccxt.binance(opts);
    await this._exchange.loadMarkets();
    this._marketsInfo = this._exchange.markets;
    log.info('Connected to Binance – %d markets loaded', Object.keys(this._marketsInfo).length);
  }

  async close(): Promise<void> {
    if (this._exchange) {
      await this._exchange.close();
      this._exchange = null;
      log.info('Binance connection closed');
    }
  }

  // ── Market Data ──

  async fetchOHLCV(symbol: string, timeframe: string, limit = 100): Promise<OHLCV[] | null> {
    return this._retry(async () => {
      const raw = await this._ex().fetchOHLCV(symbol, timeframe, undefined, limit);
      return this._parseOHLCV(raw as number[][]);
    });
  }

  async fetchOHLCVHistory(symbol: string, timeframe: string, sinceMs: number): Promise<OHLCV[] | null> {
    return this._retry(async () => {
      const pageLimit = 1000;
      const allData: number[][] = [];
      let currentSince = sinceMs;

      while (true) {
        const raw = await this._ex().fetchOHLCV(symbol, timeframe, currentSince, pageLimit) as number[][];
        if (!raw || raw.length === 0) break;
        allData.push(...raw);
        if (raw.length < pageLimit) break;
        currentSince = raw[raw.length - 1][0] + 1;
        await this._sleep(500);
      }

      return this._parseOHLCV(allData);
    });
  }

  async fetchPrice(symbol: string): Promise<number | null> {
    return this._retry(async () => {
      const ticker = await this._ex().fetchTicker(symbol);
      return ticker.last ?? null;
    });
  }

  async fetchSpread(symbol: string): Promise<number | null> {
    return this._retry(async () => {
      const ob = await this._ex().fetchOrderBook(symbol, 5);
      if (!ob.bids.length || !ob.asks.length) return null;
      const bestBid = ob.bids[0]?.[0];
      const bestAsk = ob.asks[0]?.[0];
      if (bestBid == null || bestAsk == null) return null;
      const mid = (bestBid + bestAsk) / 2;
      if (mid === 0) return null;
      return ((bestAsk - bestBid) / mid) * 100;
    });
  }

  // ── Orders ──

  async submitOrder(order: OrderRequest): Promise<OrderResult | null> {
    if (!this.isLive) {
      log.info({ order: { symbol: order.symbol, side: order.side, type: order.type } }, 'Order skipped (not live)');
      return null;
    }

    return this._retry(async () => {
      const ex = this._ex();
      const qty = order.quantity.toNumber();
      let raw: Awaited<ReturnType<Exchange['createOrder']>>;

      if (order.type === OrderType.MARKET) {
        raw =
          order.side === Side.BUY
            ? await ex.createMarketBuyOrder(order.symbol, qty)
            : await ex.createMarketSellOrder(order.symbol, qty);
      } else {
        const price = order.price!.toNumber();
        raw =
          order.side === Side.BUY
            ? await ex.createLimitBuyOrder(order.symbol, qty, price)
            : await ex.createLimitSellOrder(order.symbol, qty, price);
      }

      const result: OrderResult = {
        id: raw.id,
        symbol: raw.symbol,
        side: order.side,
        quantity: new Decimal(raw.filled ?? qty),
        fillPrice: new Decimal(raw.average ?? raw.price ?? 0),
        status: this._mapOrderStatus(raw.status),
        timestamp: new Date(raw.timestamp ?? Date.now()),
      };

      orderLogger.info(result, 'Order executed');
      return result;
    });
  }

  async cancelOrder(orderId: string, symbol: string): Promise<boolean> {
    if (!this.isLive) return false;

    const result = await this._retry(async () => {
      await this._ex().cancelOrder(orderId, symbol);
      log.info({ orderId, symbol }, 'Order cancelled');
      return true;
    });
    return result ?? false;
  }

  async fetchBalance(): Promise<Record<string, number> | null> {
    if (!this.isLive) return null;

    return this._retry(async () => {
      const balance = await this._ex().fetchBalance();
      const result: Record<string, number> = {};
      for (const [currency, data] of Object.entries(balance.total ?? {})) {
        const val = Number(data);
        if (val > 0) result[currency] = val;
      }
      return result;
    });
  }

  // ── Validation ──

  validateOrder(symbol: string, quantity: number, price: number): { valid: boolean; reason: string } {
    const minNotional = this.getMinNotional(symbol);
    if (quantity * price < minNotional) {
      return { valid: false, reason: `Notional ${quantity * price} below minimum ${minNotional}` };
    }

    const info = this._marketsInfo[symbol];
    const minQty = info?.limits?.amount?.min ?? 0;
    if (quantity < minQty) {
      return { valid: false, reason: `Quantity ${quantity} below minimum ${minQty}` };
    }

    return { valid: true, reason: '' };
  }

  getMinNotional(symbol: string): number {
    const info = this._marketsInfo[symbol];
    return info?.limits?.cost?.min ?? 10.0;
  }

  getStepSize(symbol: string): number {
    const info = this._marketsInfo[symbol];
    const precision = info?.precision?.amount ?? 8;
    return Math.pow(10, -precision);
  }

  // ── Private Helpers ──

  private _ex(): Exchange {
    if (!this._exchange) throw new Error('Binance not connected – call connect() first');
    return this._exchange;
  }

  private _parseOHLCV(raw: number[][]): OHLCV[] {
    return raw.map(([timestamp, open, high, low, close, volume]) => ({
      timestamp,
      open,
      high,
      low,
      close,
      volume,
    }));
  }

  private _mapOrderStatus(status: string | undefined): OrderResult['status'] {
    switch (status) {
      case 'closed':
        return 'filled';
      case 'canceled':
      case 'cancelled':
      case 'rejected':
      case 'expired':
        return 'rejected';
      case 'open':
        return 'pending';
      default:
        return 'partial';
    }
  }

  private async _retry<T>(fn: () => Promise<T>, maxRetries = 3, baseDelay = 2000): Promise<T | null> {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn({ attempt, maxRetries, error: msg }, 'Retry attempt');
        if (attempt === maxRetries) {
          log.error({ error: msg }, 'All retries exhausted');
          return null;
        }
        await this._sleep(baseDelay * Math.pow(2, attempt - 1));
      }
    }
    return null;
  }

  private _sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
