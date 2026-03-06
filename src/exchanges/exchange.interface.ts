import type { ExchangeType, OHLCV, OrderRequest, OrderResult } from '../core/types.js';

export interface IExchange {
  readonly type: ExchangeType;
  readonly isLive: boolean;

  connect(): Promise<void>;
  close(): Promise<void>;

  fetchOHLCV(symbol: string, timeframe: string, limit?: number): Promise<OHLCV[] | null>;
  fetchOHLCVHistory(symbol: string, timeframe: string, sinceMs: number): Promise<OHLCV[] | null>;
  fetchPrice(symbol: string): Promise<number | null>;
  fetchSpread(symbol: string): Promise<number | null>;

  submitOrder(order: OrderRequest): Promise<OrderResult | null>;
  cancelOrder(orderId: string, symbol: string): Promise<boolean>;
  fetchBalance(): Promise<Record<string, number> | null>;

  validateOrder(symbol: string, quantity: number, price: number): { valid: boolean; reason: string };
  getMinNotional(symbol: string): number;
  getStepSize(symbol: string): number;
}
