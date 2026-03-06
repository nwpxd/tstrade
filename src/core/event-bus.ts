import { EventEmitter } from 'events';
import type { Signal, TradeRecord } from './types.js';

export interface BotEvents {
  signal: [signal: Signal & { symbol: string }];
  'trade:open': [trade: { symbol: string; price: number; size: number }];
  'trade:close': [trade: TradeRecord];
  'stop:triggered': [symbol: string, reason: string];
  'circuit-breaker:activated': [consecutiveStops: number];
  'daily-limit:hit': [dailyPnl: number];
  'price:update': [symbol: string, price: number];
  error: [error: Error, context: string];
}

export class EventBus extends EventEmitter {
  emit<K extends keyof BotEvents>(event: K, ...args: BotEvents[K]): boolean {
    return super.emit(event, ...args);
  }

  on<K extends keyof BotEvents>(event: K, listener: (...args: BotEvents[K]) => void): this {
    return super.on(event, listener as (...args: unknown[]) => void);
  }

  once<K extends keyof BotEvents>(event: K, listener: (...args: BotEvents[K]) => void): this {
    return super.once(event, listener as (...args: unknown[]) => void);
  }
}
