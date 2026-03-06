import { readFileSync, existsSync } from 'fs';
import { parse as parseYaml } from 'yaml';
import { config as loadEnv } from 'dotenv';
import type { AppConfig, PolymarketConfig } from './core/types.js';
import { TradingMode } from './core/types.js';

loadEnv();

const DEFAULT_CONFIG: AppConfig = {
  mode: TradingMode.PAPER,
  capital: 1000,
  symbols: [
    'BTC/USDT', 'ETH/USDT', 'SOL/USDT', 'BNB/USDT',
    'AVAX/USDT', 'ADA/USDT', 'DOGE/USDT', 'LINK/USDT',
  ],
  timeframe: '1h',
  htf: '4h',
  scanInterval: 60,
  maxPositions: 5,
  riskPerTradeUsd: 15,
  maxCorrelated: 2,
  maxDailyLoss: 0.05,
  circuitBreakerMax: 3,

  adxPeriod: 14,
  adxTrendThreshold: 25,
  adxRangeThreshold: 20,
  bbPeriod: 20,
  bbStd: 2.0,
  atrSlMult: 2.0,
  atrTpMult: 4.0,
  buyScore: 0.35,
  sellScore: -0.30,
  maxSpreadPct: 0.3,
  minVolumeRatio: 0.30,

  trailPhase1R: 1.0,
  trailPhase2R: 2.0,
  trailPhase3Atr: 0.75,

  useLimitOrders: false,
  limitOrderOffsetPct: 0.05,
  reconcileInterval: 3600,
  retryMax: 3,
  retryBaseDelay: 2,

  binanceApiKey: '',
  binanceSecret: '',

  discordWebhook: '',
  dashboardPort: 8080,
  backtestMonths: 6,
  backtestInitialCapital: 1000,
};

export function loadConfig(configPath: string = 'config.yaml'): AppConfig {
  const config = { ...DEFAULT_CONFIG };

  // Load YAML overrides
  if (existsSync(configPath)) {
    const raw = readFileSync(configPath, 'utf-8');
    const yaml = parseYaml(raw) as Record<string, unknown> | null;
    if (yaml) {
      applyYamlOverrides(config, yaml);
    }
  }

  // Load env vars
  config.binanceApiKey = process.env.BINANCE_API_KEY ?? '';
  config.binanceSecret = process.env.BINANCE_SECRET ?? '';
  config.discordWebhook = process.env.DISCORD_WEBHOOK ?? config.discordWebhook;

  // Polymarket from env
  const polyKey = process.env.POLYMARKET_PRIVATE_KEY;
  if (polyKey && config.polymarket) {
    config.polymarket.privateKey = polyKey;
  } else if (polyKey) {
    config.polymarket = {
      privateKey: polyKey,
      budget: 500,
      maxPerMarket: 100,
      maxOpenPositions: 5,
      minLiquidity: 1000,
      minVolume: 500,
      strategies: ['event-driven'],
    };
  }

  return config;
}

function applyYamlOverrides(config: AppConfig, yaml: Record<string, unknown>): void {
  const map: Record<string, keyof AppConfig> = {
    symbols: 'symbols',
    timeframe: 'timeframe',
    htf: 'htf',
    scan_interval: 'scanInterval',
    max_positions: 'maxPositions',
    risk_per_trade_usd: 'riskPerTradeUsd',
    max_correlated: 'maxCorrelated',
    max_daily_loss: 'maxDailyLoss',
    circuit_breaker: 'circuitBreakerMax',
    adx_period: 'adxPeriod',
    adx_trend_threshold: 'adxTrendThreshold',
    adx_range_threshold: 'adxRangeThreshold',
    bb_period: 'bbPeriod',
    bb_std: 'bbStd',
    atr_sl_mult: 'atrSlMult',
    atr_tp_mult: 'atrTpMult',
    buy_score: 'buyScore',
    sell_score: 'sellScore',
    max_spread_pct: 'maxSpreadPct',
    min_volume_ratio: 'minVolumeRatio',
    trail_phase1_r: 'trailPhase1R',
    trail_phase2_r: 'trailPhase2R',
    trail_phase3_atr: 'trailPhase3Atr',
    use_limit_orders: 'useLimitOrders',
    limit_order_offset_pct: 'limitOrderOffsetPct',
    reconcile_interval: 'reconcileInterval',
    retry_max: 'retryMax',
    retry_base_delay: 'retryBaseDelay',
    discord_webhook: 'discordWebhook',
    backtest_months: 'backtestMonths',
    backtest_initial_capital: 'backtestInitialCapital',
  };

  for (const [yamlKey, configKey] of Object.entries(map)) {
    if (yamlKey in yaml && yaml[yamlKey] !== undefined) {
      (config as unknown as Record<string, unknown>)[configKey] = yaml[yamlKey];
    }
  }

  // Polymarket sub-config
  if (yaml.polymarket && typeof yaml.polymarket === 'object') {
    const poly = yaml.polymarket as Record<string, unknown>;
    config.polymarket = {
      privateKey: '',
      budget: (poly.budget as number) ?? 500,
      maxPerMarket: (poly.max_per_market as number) ?? 100,
      maxOpenPositions: (poly.max_open_positions as number) ?? 5,
      minLiquidity: (poly.min_liquidity as number) ?? 1000,
      minVolume: (poly.min_volume as number) ?? 500,
      strategies: (poly.strategies as PolymarketConfig['strategies']) ?? ['event-driven'],
      copyTrading: poly.copy_trading as PolymarketConfig['copyTrading'],
      marketMaking: poly.market_making as PolymarketConfig['marketMaking'],
    };
  }
}
