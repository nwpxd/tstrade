import type { Signal, OHLCV, AppConfig, ExchangeType, OrderBook, PolymarketCondition } from '../core/types.js';

export interface StrategyContext {
  symbol: string;
  exchange: ExchangeType;
  config: AppConfig;
  ohlcv?: OHLCV[];
  ohlcvHTF?: OHLCV[];
  orderBook?: OrderBook;
  marketInfo?: PolymarketCondition;
}

export interface IStrategy {
  readonly name: string;
  readonly exchange: ExchangeType;
  evaluate(context: StrategyContext): Signal;
}
