import { Decimal } from 'decimal.js';
type Dec = InstanceType<typeof Decimal>;

// ── Enums ──

export enum TradingMode {
  PAPER = 'PAPER',
  LIVE = 'LIVE',
  DRY_RUN = 'DRY_RUN',
  BACKTEST = 'BACKTEST',
}

export enum ExchangeType {
  BINANCE = 'BINANCE',
  POLYMARKET = 'POLYMARKET',
}

export enum Side {
  BUY = 'BUY',
  SELL = 'SELL',
}

export enum SignalAction {
  BUY = 'BUY',
  SELL = 'SELL',
  HOLD = 'HOLD',
}

export enum MarketRegime {
  TRENDING = 'trending',
  RANGING = 'ranging',
  TRANSITION = 'transition',
  UNKNOWN = 'unknown',
}

export enum TrailPhase {
  NONE = 0,
  BREAKEVEN = 1,
  ATR_TRAIL = 2,
  TIGHT_TRAIL = 3,
}

export enum OrderType {
  MARKET = 'MARKET',
  LIMIT = 'LIMIT',
}

// ── Market Data ──

export interface OHLCV {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface OrderBookLevel {
  price: Dec;
  size: Dec;
}

export interface OrderBook {
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
  timestamp: number;
}

export interface Ticker {
  symbol: string;
  last: Dec;
  bid: Dec;
  ask: Dec;
  volume24h: number;
}

// ── Signals ──

export interface Signal {
  action: SignalAction;
  score: number;
  reason: string;
  atr: number;
  regime: MarketRegime;
  htfTrend: string;
  metadata?: Record<string, unknown>;
}

// ── Positions ──

export interface Position {
  symbol: string;
  exchange: ExchangeType;
  entry: Dec;
  quantity: Dec;
  cost: Dec;
  current: Dec;
  highSinceEntry: Dec;
  stopLoss: Dec;
  takeProfit: Dec;
  atr: Dec;
  risk1R: Dec;
  trailPhase: TrailPhase;
  trailConfig: TrailConfig;
  openedAt: Date;
}

export interface TrailConfig {
  phase1R: Dec;
  phase2R: Dec;
  phase3Atr: Dec;
}

// ── Orders ──

export interface OrderRequest {
  symbol: string;
  side: Side;
  type: OrderType;
  quantity: Dec;
  price?: Dec;
}

export interface OrderResult {
  id: string;
  symbol: string;
  side: Side;
  quantity: Dec;
  fillPrice: Dec;
  status: 'filled' | 'partial' | 'rejected' | 'pending';
  timestamp: Date;
}

// ── Trade Record ──

export interface TradeRecord {
  time: string;
  symbol: string;
  exchange: ExchangeType;
  entry: number;
  exit: number;
  pnl: number;
  reason: string;
}

// ── Polymarket-Specific ──

export interface PolymarketCondition {
  conditionId: string;
  questionId: string;
  question: string;
  slug: string;
  outcomes: string[];
  tokens: PolymarketToken[];
  endDate: Date;
  volume: number;
  liquidity: number;
  category: string;
  active: boolean;
}

export interface PolymarketToken {
  tokenId: string;
  outcome: string;
  price: Dec;
  side: 'YES' | 'NO';
}

export interface PolymarketPosition {
  conditionId: string;
  tokenId: string;
  outcome: string;
  question: string;
  size: Dec;
  avgEntry: Dec;
  currentPrice: Dec;
  maxLoss: Dec;
  maxGain: Dec;
}

// ── Config ──

export interface AppConfig {
  mode: TradingMode;
  capital: number;
  symbols: string[];
  timeframe: string;
  htf: string;
  scanInterval: number;
  maxPositions: number;
  riskPerTradeUsd: number;
  maxCorrelated: number;
  maxDailyLoss: number;
  circuitBreakerMax: number;

  // Strategy params
  adxPeriod: number;
  adxTrendThreshold: number;
  adxRangeThreshold: number;
  bbPeriod: number;
  bbStd: number;
  atrSlMult: number;
  atrTpMult: number;
  buyScore: number;
  sellScore: number;
  maxSpreadPct: number;
  minVolumeRatio: number;

  // Trailing stop config
  trailPhase1R: number;
  trailPhase2R: number;
  trailPhase3Atr: number;

  // Execution
  useLimitOrders: boolean;
  limitOrderOffsetPct: number;
  reconcileInterval: number;
  retryMax: number;
  retryBaseDelay: number;

  // Binance credentials
  binanceApiKey: string;
  binanceSecret: string;

  // Polymarket
  polymarket?: PolymarketConfig;

  // Notifications
  discordWebhook: string;

  // Dashboard
  dashboardPort: number;

  // Backtest
  backtestMonths: number;
  backtestInitialCapital: number;
}

export interface PolymarketConfig {
  privateKey: string;
  budget: number;
  maxPerMarket: number;
  maxOpenPositions: number;
  minLiquidity: number;
  minVolume: number;
  strategies: PolyStrategyName[];
  copyTrading?: {
    wallets: string[];
    minTradeSize: number;
    maxDelay: number;
  };
  marketMaking?: {
    spreadTarget: number;
    maxInventory: number;
    requoteInterval: number;
  };
}

export type PolyStrategyName = 'market-making' | 'event-driven' | 'copy-trading';

// ── Dashboard State ──

export interface DashboardState {
  portfolio: {
    cash: number;
    exposure: number;
    value: number;
    pnl: number;
    pnlPct: number;
    initial: number;
  };
  metrics: {
    dailyPnl: number;
    tradesToday: number;
    totalTrades: number;
    winRate: number;
    regime: string;
  };
  circuitBreaker: {
    active: boolean;
    remaining: string;
    consecutiveStops: number;
  };
  positions: PositionView[];
  signals: SignalView[];
  logs: LogEntry[];
  config: ConfigView;
  polymarket?: {
    budget: number;
    deployed: number;
    unrealizedPnl: number;
    positions: PolyPositionView[];
    watchlist: PolyMarketView[];
  };
  totalValue: number;
}

export interface PositionView {
  symbol: string;
  entry: number;
  current: number;
  pnl: number;
  pnlPct: number;
  stopLoss: number;
  takeProfit: number;
  trailPhase: number;
}

export interface SignalView {
  time: string;
  symbol: string;
  action: string;
  score: number;
  reason: string;
  regime: string;
}

export interface LogEntry {
  time: string;
  level: string;
  message: string;
}

export interface ConfigView {
  mode: string;
  symbols: string[];
  timeframe: string;
  htf: string;
  riskPerTrade: number;
  maxPositions: number;
}

export interface PolyPositionView {
  question: string;
  outcome: string;
  probability: number;
  entryProb: number;
  size: number;
  pnl: number;
  maxGain: number;
  maxLoss: number;
  expiresAt: string;
}

export interface PolyMarketView {
  question: string;
  volume: number;
  liquidity: number;
  yesPrice: number;
  noPrice: number;
  endDate: string;
  category: string;
}
