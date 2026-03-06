export interface INotifier {
  tradeBuy(symbol: string, price: number, size: number, reason: string): Promise<void>;
  tradeSell(symbol: string, price: number, pnl: number, reason: string): Promise<void>;
  circuitBreaker(consecutiveStops: number, remaining: string): Promise<void>;
  dailyLossLimit(dailyPnl: number, maxLoss: number): Promise<void>;
}
