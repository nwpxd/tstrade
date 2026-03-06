import { Decimal } from 'decimal.js';
import { createHmac } from 'crypto';
import type { IExchange } from '../exchange.interface.js';
import {
  ExchangeType,
  type AppConfig,
  type OHLCV,
  type OrderBook,
  type OrderBookLevel,
  type OrderRequest,
  type OrderResult,
} from '../../core/types.js';
import { createLogger, orderLogger } from '../../core/logger.js';

const log = createLogger('polymarket');

const CLOB_BASE_URL = 'https://clob.polymarket.com';

interface ClobPriceResponse {
  price?: string | number;
}

interface ClobBookLevel {
  price: string;
  size: string;
}

interface ClobBookResponse {
  bids?: ClobBookLevel[];
  asks?: ClobBookLevel[];
  timestamp?: string | number;
}

interface ClobOrderResponse {
  orderID?: string;
  id?: string;
  status?: string;
  avg_price?: string | number;
  size_matched?: string | number;
}

export class PolymarketAdapter implements IExchange {
  readonly type = ExchangeType.POLYMARKET;
  readonly isLive: boolean;

  private readonly _privateKey: string;
  private readonly _config: AppConfig;
  private readonly _clobBaseUrl: string;

  // Auth credentials derived from private key
  private _apiKey = '';
  private _apiSecret = '';
  private _passphrase = '';
  private _address = '';

  private _connected = false;
  private _orderSeq = 0;

  constructor(privateKey: string, isLive: boolean, config: AppConfig) {
    this._privateKey = privateKey;
    this.isLive = isLive;
    this._config = config;
    this._clobBaseUrl = CLOB_BASE_URL;
  }

  // ── Lifecycle ──

  async connect(): Promise<void> {
    if (this._connected) return;

    if (this.isLive && this._privateKey) {
      await this._deriveApiCredentials();
      log.info('Polymarket CLOB client initialized (LIVE mode)');
    } else {
      log.info('Polymarket adapter initialized (PAPER mode — read-only API access)');
    }

    // Verify connectivity with a simple request
    try {
      const response = await fetch(`${this._clobBaseUrl}/time`);
      if (response.ok) {
        log.info('Connected to Polymarket CLOB API');
      } else {
        log.warn({ status: response.status }, 'CLOB API /time returned non-OK status');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.warn({ error: msg }, 'Could not reach CLOB API — will retry on requests');
    }

    this._connected = true;
  }

  async close(): Promise<void> {
    this._connected = false;
    log.info('Polymarket adapter closed');
  }

  // ── Market Data ──

  async fetchPrice(tokenId: string): Promise<number | null> {
    return this._retry(async () => {
      const url = `${this._clobBaseUrl}/price?token_id=${encodeURIComponent(tokenId)}&side=buy`;
      const response = await fetch(url);
      if (!response.ok) {
        log.warn({ status: response.status, tokenId }, 'Failed to fetch price');
        return null;
      }

      const data = (await response.json()) as ClobPriceResponse;
      const price = Number(data.price ?? 0);
      return price > 0 ? price : null;
    });
  }

  async fetchOrderBook(tokenId: string): Promise<OrderBook | null> {
    return this._retry(async () => {
      const url = `${this._clobBaseUrl}/book?token_id=${encodeURIComponent(tokenId)}`;
      const response = await fetch(url);
      if (!response.ok) {
        log.warn({ status: response.status, tokenId }, 'Failed to fetch order book');
        return null;
      }

      const data = (await response.json()) as ClobBookResponse;
      return this._parseOrderBook(data);
    });
  }

  async fetchOHLCV(_symbol: string, _timeframe: string, _limit?: number): Promise<OHLCV[] | null> {
    // Polymarket does not provide OHLCV candle data
    return null;
  }

  async fetchOHLCVHistory(_symbol: string, _timeframe: string, _sinceMs: number): Promise<OHLCV[] | null> {
    // Polymarket does not provide OHLCV candle data
    return null;
  }

  async fetchSpread(tokenId: string): Promise<number | null> {
    const book = await this.fetchOrderBook(tokenId);
    if (!book || book.bids.length === 0 || book.asks.length === 0) return null;

    const bestBid = book.bids[0].price.toNumber();
    const bestAsk = book.asks[0].price.toNumber();
    const mid = (bestBid + bestAsk) / 2;
    if (mid === 0) return null;

    return ((bestAsk - bestBid) / mid) * 100;
  }

  // ── Orders ──

  async submitOrder(order: OrderRequest): Promise<OrderResult | null> {
    if (!this.isLive) {
      log.info(
        { symbol: order.symbol, side: order.side, type: order.type },
        'Order skipped (not live)',
      );
      return null;
    }

    if (!this._apiKey) {
      log.error('Cannot submit order — API credentials not configured');
      return null;
    }

    return this._retry(async () => {
      const body = JSON.stringify({
        token_id: order.symbol,
        side: order.side.toString(),
        size: order.quantity.toString(),
        price: order.price?.toString() ?? '',
        type: order.type.toString(),
      });

      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = this._signRequest('POST', '/order', body, timestamp);

      const response = await fetch(`${this._clobBaseUrl}/order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'POLY_ADDRESS': this._address,
          'POLY_API_KEY': this._apiKey,
          'POLY_SIGNATURE': signature,
          'POLY_TIMESTAMP': timestamp,
          'POLY_PASSPHRASE': this._passphrase,
        },
        body,
      });

      if (!response.ok) {
        const errorText = await response.text();
        log.error({ status: response.status, error: errorText }, 'Order submission failed');
        return null;
      }

      const data = (await response.json()) as ClobOrderResponse;
      const result: OrderResult = {
        id: data.orderID ?? data.id ?? this._nextId(),
        symbol: order.symbol,
        side: order.side,
        quantity: new Decimal(data.size_matched ?? order.quantity.toString()),
        fillPrice: new Decimal(data.avg_price ?? order.price?.toString() ?? '0'),
        status: this._mapOrderStatus(data.status),
        timestamp: new Date(),
      };

      orderLogger.info(result, 'Polymarket order executed');
      return result;
    });
  }

  async cancelOrder(orderId: string, _symbol: string): Promise<boolean> {
    if (!this.isLive) return false;

    if (!this._apiKey) {
      log.error('Cannot cancel order — API credentials not configured');
      return false;
    }

    const result = await this._retry(async () => {
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = this._signRequest('DELETE', `/order/${orderId}`, '', timestamp);

      const response = await fetch(`${this._clobBaseUrl}/order/${orderId}`, {
        method: 'DELETE',
        headers: {
          'POLY_ADDRESS': this._address,
          'POLY_API_KEY': this._apiKey,
          'POLY_SIGNATURE': signature,
          'POLY_TIMESTAMP': timestamp,
          'POLY_PASSPHRASE': this._passphrase,
        },
      });

      if (!response.ok) {
        log.warn({ orderId, status: response.status }, 'Failed to cancel order');
        return false;
      }

      log.info({ orderId }, 'Polymarket order cancelled');
      return true;
    });

    return result ?? false;
  }

  async fetchBalance(): Promise<Record<string, number> | null> {
    if (!this.isLive || !this._apiKey) return null;

    return this._retry(async () => {
      const timestamp = Math.floor(Date.now() / 1000).toString();
      const signature = this._signRequest('GET', '/balance', '', timestamp);

      const response = await fetch(`${this._clobBaseUrl}/balance`, {
        headers: {
          'POLY_ADDRESS': this._address,
          'POLY_API_KEY': this._apiKey,
          'POLY_SIGNATURE': signature,
          'POLY_TIMESTAMP': timestamp,
          'POLY_PASSPHRASE': this._passphrase,
        },
      });

      if (!response.ok) return null;

      const data = (await response.json()) as Record<string, unknown>;
      const usdc = Number(data.balance ?? data.usdc ?? 0);
      return { USDC: usdc };
    });
  }

  // ── Validation ──

  validateOrder(_symbol: string, quantity: number, price: number): { valid: boolean; reason: string } {
    // Polymarket minimum order is typically $1
    const notional = quantity * price;
    if (notional < 1) {
      return { valid: false, reason: `Notional ${notional.toFixed(2)} below minimum $1` };
    }

    // Price must be between 0 and 1 for prediction markets
    if (price < 0 || price > 1) {
      return { valid: false, reason: `Price ${price} must be between 0 and 1` };
    }

    if (quantity <= 0) {
      return { valid: false, reason: `Quantity must be positive` };
    }

    return { valid: true, reason: '' };
  }

  getMinNotional(_symbol: string): number {
    return 1.0; // $1 minimum on Polymarket
  }

  getStepSize(_symbol: string): number {
    return 0.01; // $0.01 step
  }

  // ── Private Helpers ──

  private async _deriveApiCredentials(): Promise<void> {
    // In a full implementation, this would derive API keys from the private key
    // using the Polymarket API key derivation endpoint.
    // For now, read from environment or config.
    this._apiKey = process.env.POLY_API_KEY ?? '';
    this._apiSecret = process.env.POLY_API_SECRET ?? '';
    this._passphrase = process.env.POLY_PASSPHRASE ?? '';
    this._address = process.env.POLY_ADDRESS ?? '';

    if (!this._apiKey) {
      log.warn('No POLY_API_KEY found — authenticated endpoints will fail');
    } else {
      log.info({ address: this._address }, 'API credentials loaded');
    }
  }

  private _signRequest(method: string, path: string, body: string, timestamp: string): string {
    if (!this._apiSecret) return '';

    const message = `${timestamp}${method}${path}${body}`;
    return createHmac('sha256', this._apiSecret).update(message).digest('hex');
  }

  private _parseOrderBook(data: ClobBookResponse): OrderBook {
    const parseLevels = (levels: ClobBookLevel[] | undefined): OrderBookLevel[] => {
      if (!levels) return [];
      return levels.map((l) => ({
        price: new Decimal(l.price),
        size: new Decimal(l.size),
      }));
    };

    return {
      bids: parseLevels(data.bids),
      asks: parseLevels(data.asks),
      timestamp: Number(data.timestamp ?? Date.now()),
    };
  }

  private _mapOrderStatus(status: string | undefined): OrderResult['status'] {
    switch (status?.toLowerCase()) {
      case 'matched':
      case 'filled':
        return 'filled';
      case 'partial':
      case 'partially_filled':
        return 'partial';
      case 'live':
      case 'open':
        return 'pending';
      default:
        return 'rejected';
    }
  }

  private _nextId(): string {
    this._orderSeq += 1;
    return `poly-${this._orderSeq}`;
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
