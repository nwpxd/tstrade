#!/usr/bin/env node

import { Command } from 'commander';
import { loadConfig } from './config.js';
import { TradingMode } from './core/types.js';
import { EventBus } from './core/event-bus.js';
import { createLogger } from './core/logger.js';
import { BinanceAdapter } from './exchanges/binance/adapter.js';
import { PaperExchange } from './exchanges/paper/paper-exchange.js';
import { MultiIndicatorStrategy } from './strategies/binance/multi-indicator.js';
import { Portfolio } from './portfolio/portfolio.js';
import { Tracker } from './tracking/tracker.js';
import { CircuitBreaker } from './risk/circuit-breaker.js';
import { DailyLossLimit } from './risk/daily-loss-limit.js';
import { DiscordNotifier } from './notifications/discord.js';
import { Engine } from './core/engine.js';

const log = createLogger('main');

const program = new Command();

program
  .name('trader-bot-ts')
  .description('Trading bot with Binance support')
  .option('--limit <n>', 'Capital in USD', '1000')
  .option('--config <path>', 'Config file', 'config.yaml')
  .option('--live', 'Live trading mode')
  .option('--dry-run', 'Live data, no real orders')
  .option('--dashboard', 'Enable web dashboard')
  .option('--port <n>', 'Dashboard port', '8080')
  .option('--backtest', 'Run backtester')
  .option('--optimize', 'Run parameter optimizer')
  .option('--months <n>', 'Backtest months', '6')
  .action(async (opts) => {
    try {
      await run(opts);
    } catch (err) {
      log.error({ err }, 'Fatal error');
      process.exit(1);
    }
  });

program.parse();

interface CliOpts {
  limit: string;
  config: string;
  live?: boolean;
  dryRun?: boolean;
  dashboard?: boolean;
  port: string;
  backtest?: boolean;
  optimize?: boolean;
  months: string;
}

async function run(opts: CliOpts): Promise<void> {
  // 1. Load config
  const config = loadConfig(opts.config);
  config.capital = Number(opts.limit);
  config.dashboardPort = Number(opts.port);
  config.backtestMonths = Number(opts.months);

  // Determine mode
  if (opts.live) {
    config.mode = TradingMode.LIVE;
  } else if (opts.dryRun) {
    config.mode = TradingMode.DRY_RUN;
  } else if (opts.backtest || opts.optimize) {
    config.mode = TradingMode.BACKTEST;
  } else {
    config.mode = TradingMode.PAPER;
  }

  log.info({ mode: config.mode, capital: config.capital, symbols: config.symbols.length }, 'Configuration loaded');

  // Handle backtest / optimize modes
  if (opts.backtest || opts.optimize) {
    const { Backtester } = await import('./backtest/backtester.js');
    const binanceForBt = new BinanceAdapter('', '', false, config);
    const bt = new Backtester(config, binanceForBt);
    if (opts.optimize) {
      await bt.optimize(Number(opts.months));
    } else {
      await bt.run(Number(opts.months));
    }
    return;
  }

  // 2. Create Binance adapter
  const isLive = config.mode === TradingMode.LIVE;
  const binance = new BinanceAdapter(
    config.binanceApiKey,
    config.binanceSecret,
    isLive,
    config,
  );

  // 3. Wrap in PaperExchange if paper or dry-run
  const exchange = (config.mode === TradingMode.PAPER || config.mode === TradingMode.DRY_RUN)
    ? new PaperExchange(binance, config.capital)
    : binance;

  // 4. Create strategy
  const strategy = new MultiIndicatorStrategy();

  // 5. Create dependencies
  const portfolio = new Portfolio(config.capital);
  const tracker = new Tracker();
  const circuitBreaker = new CircuitBreaker(config.circuitBreakerMax);
  const dailyLossLimit = new DailyLossLimit(config.maxDailyLoss, config.capital);
  const notifier = new DiscordNotifier(config.discordWebhook);
  const eventBus = new EventBus();

  // 6. Create engine
  const engine = new Engine({
    config,
    exchange,
    strategy,
    portfolio,
    tracker,
    circuitBreaker,
    dailyLossLimit,
    notifier,
    eventBus,
  });

  // 7. Dashboard
  let dashboard: { stop(): Promise<void> } | null = null;
  if (opts.dashboard) {
    const { DashboardServer } = await import('./dashboard/server.js');
    const srv = new DashboardServer(engine, config.dashboardPort);
    await srv.start();
    dashboard = srv;
    log.info({ port: config.dashboardPort }, 'Dashboard started at http://localhost:%d', config.dashboardPort);
  }

  // 8. Graceful shutdown
  const shutdown = async () => {
    log.info('Shutdown signal received');
    await engine.stop();
    if (dashboard) await dashboard.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Start engine
  log.info('Starting engine...');
  await engine.start();
}
