import type { ExchangeType } from '../core/types.js';
import type { IStrategy } from './strategy.interface.js';

export class StrategyRegistry {
  private strategies: IStrategy[] = [];

  register(strategy: IStrategy): void {
    this.strategies.push(strategy);
  }

  getForExchange(exchange: ExchangeType): IStrategy[] {
    return this.strategies.filter((s) => s.exchange === exchange);
  }

  get(exchange: ExchangeType, name: string): IStrategy | undefined {
    return this.strategies.find(
      (s) => s.exchange === exchange && s.name === name,
    );
  }
}
