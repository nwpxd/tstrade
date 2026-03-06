import { Decimal } from 'decimal.js';
import type { AppConfig, OHLCV, Signal, SignalView, LogEntry, Position } from './types.js';
import { SignalAction, TradingMode, Side, OrderType, ExchangeType } from './types.js';
import type { IExchange } from '../exchanges/exchange.interface.js';
import type { IStrategy, StrategyContext } from '../strategies/strategy.interface.js';
import type { INotifier } from '../notifications/notifier.interface.js';
import { Portfolio } from '../portfolio/portfolio.js';
import { Tracker } from '../tracking/tracker.js';
import { CircuitBreaker } from '../risk/circuit-breaker.js';
import { DailyLossLimit } from '../risk/daily-loss-limit.js';
import { positionSizeAtr } from '../risk/position-sizer.js';
import { checkCorrelation } from '../risk/correlation-guard.js';
import { EventBus } from './event-bus.js';
import { createLogger, orderLogger } from './logger.js';

const log = createLogger('engine');

interface EngineOpts {
  config: AppConfig;
  exchange: IExchange;
  strategy: IStrategy;
  portfolio: Portfolio;
  tracker: Tracker;
  circuitBreaker: CircuitBreaker;
  dailyLossLimit: DailyLossLimit;
  notifier: INotifier;
  eventBus: EventBus;
}

interface HtfCacheEntry {
  ohlcv: OHLCV[];
  fetched: Date;
}

export class Engine {
  private readonly _config: AppConfig;
  private readonly _exchange: IExchange;
  private readonly _strategy: IStrategy;
  private readonly _portfolio: Portfolio;
  private readonly _tracker: Tracker;
  private readonly _circuitBreaker: CircuitBreaker;
  private readonly _dailyLossLimit: DailyLossLimit;
  private readonly _notifier: INotifier;
  private readonly _eventBus: EventBus;

  private _running = false;
  private _currentDay: string;
  private _lastReconcile = 0;
  private _htfCache = new Map<string, HtfCacheEntry>();

  // Dashboard buffers
  readonly signals: SignalView[] = [];
  readonly logCapture: LogEntry[] = [];

  constructor(opts: EngineOpts) {
    this._config = opts.config;
    this._exchange = opts.exchange;
    this._strategy = opts.strategy;
    this._portfolio = opts.portfolio;
    this._tracker = opts.tracker;
    this._circuitBreaker = opts.circuitBreaker;
    this._dailyLossLimit = opts.dailyLossLimit;
    this._notifier = opts.notifier;
    this._eventBus = opts.eventBus;
    this._currentDay = new Date().toISOString().slice(0, 10);
  }

  // ── Public accessors for dashboard ──

  get config(): AppConfig { return this._config; }
  get portfolio(): Portfolio { return this._portfolio; }
  get tracker(): Tracker { return this._tracker; }
  get circuitBreaker(): CircuitBreaker { return this._circuitBreaker; }
  get dailyLossLimit(): DailyLossLimit { return this._dailyLossLimit; }

  // ── Lifecycle ──

  async start(): Promise<void> {
    log.info({ mode: this._config.mode, symbols: this._config.symbols.length }, 'Engine starting');

    await this._exchange.connect();
    this._portfolio.loadState();
    this._running = true;

    this._captureLog('info', `Engine started in ${this._config.mode} mode`);

    try {
      await Promise.all([
        this._loop(),
        this._stopChecker(),
        this._monitor(),
      ]);
    } catch (err) {
      if (this._running) {
        log.error({ err }, 'Engine loop error');
        this._eventBus.emit('error', err instanceof Error ? err : new Error(String(err)), 'engine');
      }
    }
  }

  async stop(): Promise<void> {
    log.info('Engine stopping');
    this._running = false;
    this._portfolio.saveState();
    await this._exchange.close();
    log.info('Engine stopped');
  }

  // ── Main scan loop ──

  private async _loop(): Promise<void> {
    while (this._running) {
      try {
        this._resetDaily();

        // Check daily loss limit
        if (this._dailyLossLimit.isHit()) {
          this._captureLog('warn', 'Daily loss limit hit – skipping scan');
          await this._sleep(this._config.scanInterval * 1000);
          continue;
        }

        // Check circuit breaker
        if (this._circuitBreaker.isPaused()) {
          this._captureLog('warn', `Circuit breaker active – ${this._circuitBreaker.remainingPause} remaining`);
          await this._sleep(this._config.scanInterval * 1000);
          continue;
        }

        // Scan all symbols
        for (const symbol of this._config.symbols) {
          if (!this._running) break;
          try {
            await this._evaluate(symbol);
          } catch (err) {
            log.error({ err, symbol }, 'Error evaluating symbol');
          }
        }

        // Maybe reconcile
        await this._maybeReconcile();

      } catch (err) {
        log.error({ err }, 'Loop iteration error');
      }

      await this._sleep(this._config.scanInterval * 1000);
    }
  }

  // ── Stop loss / take profit checker ──

  private async _stopChecker(): Promise<void> {
    while (this._running) {
      try {
        for (const [symbol, pos] of this._portfolio.positions) {
          const price = await this._exchange.fetchPrice(symbol);
          if (price === null) continue;

          const decPrice = new Decimal(price);
          this._portfolio.updatePrice(symbol, decPrice);
          const stopReason = this._portfolio.checkStops(symbol, decPrice);

          if (stopReason) {
            log.info({ symbol, price, reason: stopReason }, 'Stop triggered');
            this._eventBus.emit('stop:triggered', symbol, stopReason);
            await this._executeSell(symbol, price, stopReason);
          }
        }
      } catch (err) {
        log.error({ err }, 'Stop checker error');
      }

      await this._sleep(15_000);
    }
  }

  // ── Monitor loop ──

  private async _monitor(): Promise<void> {
    while (this._running) {
      try {
        const val = this._portfolio.value;
        const pnl = this._portfolio.pnl;
        const pnlPct = this._portfolio.pnlPct;
        const posCount = this._portfolio.positions.size;
        const dailyPnl = this._dailyLossLimit.dailyPnl;

        log.info(
          { value: val.toFixed(2), pnl: pnl.toFixed(2), pnlPct: pnlPct.toFixed(2), positions: posCount, dailyPnl: dailyPnl.toFixed(2) },
          'Portfolio status',
        );

        this._captureLog('info', `Portfolio: $${val.toFixed(2)} | PnL: $${pnl.toFixed(2)} (${pnlPct.toFixed(1)}%) | Positions: ${posCount}`);

        this._portfolio.recordEquity();
      } catch (err) {
        log.error({ err }, 'Monitor error');
      }

      await this._sleep(5 * 60 * 1000); // 5 minutes
    }
  }

  // ── Evaluate a single symbol ──

  private async _evaluate(symbol: string): Promise<void> {
    // Fetch OHLCV
    const ohlcv = await this._exchange.fetchOHLCV(symbol, this._config.timeframe);
    if (!ohlcv || ohlcv.length === 0) {
      log.debug({ symbol }, 'No OHLCV data');
      return;
    }

    // Fetch current price
    const price = await this._exchange.fetchPrice(symbol);
    if (price === null) return;

    // Check spread in live mode
    if (this._exchange.isLive) {
      const spread = await this._exchange.fetchSpread(symbol);
      if (spread !== null && spread > this._config.maxSpreadPct) {
        log.debug({ symbol, spread }, 'Spread too wide');
        return;
      }
    }

    // HTF data (cached 15 min)
    const htfOhlcv = await this._getHtfData(symbol);

    // Build strategy context
    const context: StrategyContext = {
      symbol,
      exchange: ExchangeType.BINANCE,
      config: this._config,
      ohlcv,
      ohlcvHTF: htfOhlcv ?? undefined,
    };

    // Run strategy
    const signal = this._strategy.evaluate(context);

    // Buffer signal for dashboard
    this._bufferSignal(symbol, signal);

    // Emit signal event
    this._eventBus.emit('signal', { ...signal, symbol });

    // Execute based on signal
    if (signal.action === SignalAction.BUY && !this._portfolio.positions.has(symbol)) {
      await this._executeBuy(symbol, price, signal);
    } else if (signal.action === SignalAction.SELL && this._portfolio.positions.has(symbol)) {
      await this._executeSell(symbol, price, signal.reason);
    }
  }

  // ── Execute buy ──

  private async _executeBuy(symbol: string, price: number, signal: Signal): Promise<void> {
    // Check max positions
    if (this._portfolio.positions.size >= this._config.maxPositions) {
      log.debug({ symbol }, 'Max positions reached');
      return;
    }

    // Correlation check
    if (!checkCorrelation(symbol, this._portfolio.positions, this._config.maxCorrelated)) {
      log.debug({ symbol }, 'Correlation limit reached');
      return;
    }

    // Cooldown check
    if (this._portfolio.isOnCooldown(symbol)) {
      log.debug({ symbol }, 'Symbol on cooldown');
      return;
    }

    // Position sizing (returns Decimal | null for sizeUsd)
    const sizeUsd = positionSizeAtr(
      this._portfolio.cash,
      this._config.riskPerTradeUsd,
      signal.atr,
      price,
      this._config.atrSlMult,
    );

    if (!sizeUsd) {
      log.debug({ symbol }, 'Position sizing returned null');
      return;
    }

    // Validate order
    const estQty = sizeUsd.div(price).toNumber();
    const validation = this._exchange.validateOrder(symbol, estQty, price);
    if (!validation.valid) {
      log.debug({ symbol, reason: validation.reason }, 'Order validation failed');
      return;
    }

    // Record in portfolio
    const decPrice = new Decimal(price);
    const decAtr = new Decimal(signal.atr);

    const bought = this._portfolio.buy(symbol, decPrice, sizeUsd, decAtr, {
      atrSlMult: this._config.atrSlMult,
      atrTpMult: this._config.atrTpMult,
      trailPhase1R: this._config.trailPhase1R,
      trailPhase2R: this._config.trailPhase2R,
      trailPhase3Atr: this._config.trailPhase3Atr,
      exchange: ExchangeType.BINANCE,
    });

    if (!bought) return;

    const size = sizeUsd.div(price).toNumber();
    this._eventBus.emit('trade:open', { symbol, price, size });
    this._captureLog('info', `BUY ${symbol} @ $${price.toFixed(4)} x ${size.toFixed(6)} | ${signal.reason}`);

    // Notify
    await this._notifier.tradeBuy(symbol, price, size, signal.reason);

    // Submit real order if live
    if (this._exchange.isLive) {
      const result = await this._exchange.submitOrder({
        symbol,
        side: Side.BUY,
        type: this._config.useLimitOrders ? OrderType.LIMIT : OrderType.MARKET,
        quantity: new Decimal(size),
        price: this._config.useLimitOrders
          ? new Decimal(price * (1 - this._config.limitOrderOffsetPct / 100))
          : undefined,
      });

      if (result) {
        orderLogger.info({ orderId: result.id, fillPrice: result.fillPrice.toString(), status: result.status }, 'Live BUY order submitted');
      }
    }
  }

  // ── Execute sell ──

  private async _executeSell(symbol: string, price: number, reason: string): Promise<void> {
    const pos = this._portfolio.positions.get(symbol);
    if (!pos) return;

    const quantity = pos.quantity.toNumber();
    const entryPrice = pos.entry.toNumber();

    // Record in portfolio (returns Decimal pnl)
    const decPrice = new Decimal(price);
    const pnlDec = this._portfolio.sell(symbol, decPrice, reason);
    const pnl = pnlDec.toNumber();

    // Circuit breaker
    if (pnl < 0) {
      this._circuitBreaker.recordStopLoss();
      if (this._circuitBreaker.isPaused()) {
        this._captureLog('warn', `Circuit breaker TRIPPED after ${this._circuitBreaker.consecutiveStops} consecutive stops`);
        await this._notifier.circuitBreaker(
          this._circuitBreaker.consecutiveStops,
          this._circuitBreaker.remainingPause,
        );
      }
    } else {
      this._circuitBreaker.recordWin();
    }

    // Daily loss limit
    this._dailyLossLimit.record(pnlDec);
    if (this._dailyLossLimit.isHit()) {
      this._captureLog('warn', `Daily loss limit hit: $${this._dailyLossLimit.dailyPnl.toFixed(2)}`);
      await this._notifier.dailyLossLimit(
        this._dailyLossLimit.dailyPnl.toNumber(),
        this._dailyLossLimit.dailyPnl.abs().toNumber(),
      );
    }

    // Track
    this._tracker.record(symbol, entryPrice, price, pnl, reason);

    // Events
    this._eventBus.emit('trade:close', {
      time: new Date().toISOString(),
      symbol,
      exchange: ExchangeType.BINANCE,
      entry: entryPrice,
      exit: price,
      pnl,
      reason,
    });

    this._captureLog('info', `SELL ${symbol} @ $${price.toFixed(4)} | PnL: $${pnl.toFixed(2)} | ${reason}`);

    // Notify
    await this._notifier.tradeSell(symbol, price, pnl, reason);

    // Submit real order if live
    if (this._exchange.isLive) {
      const orderResult = await this._exchange.submitOrder({
        symbol,
        side: Side.SELL,
        type: OrderType.MARKET,
        quantity: new Decimal(quantity),
      });

      if (orderResult) {
        orderLogger.info({ orderId: orderResult.id, fillPrice: orderResult.fillPrice.toString(), status: orderResult.status }, 'Live SELL order submitted');
      }
    }

    // Save state after trade
    this._portfolio.saveState();
  }

  // ── Reconciliation ──

  private async _maybeReconcile(): Promise<void> {
    if (!this._exchange.isLive) return;

    const now = Date.now();
    if (now - this._lastReconcile < this._config.reconcileInterval * 1000) return;
    this._lastReconcile = now;

    try {
      const balance = await this._exchange.fetchBalance();
      if (balance) {
        const usdBalance = balance['USDT'] ?? balance['USD'] ?? 0;
        const portfolioCash = this._portfolio.cash.toNumber();
        const diff = Math.abs(usdBalance - portfolioCash);

        if (diff > 1) {
          log.warn(
            { exchangeBalance: usdBalance, portfolioCash, diff: diff.toFixed(2) },
            'Balance discrepancy detected',
          );
          this._captureLog('warn', `Balance discrepancy: exchange=$${usdBalance.toFixed(2)} vs portfolio=$${portfolioCash.toFixed(2)}`);
        } else {
          log.info({ balance: usdBalance.toFixed(2) }, 'Reconciliation OK');
        }
      }
    } catch (err) {
      log.error({ err }, 'Reconciliation error');
    }
  }

  // ── HTF cache ──

  private async _getHtfData(symbol: string): Promise<OHLCV[] | null> {
    const cached = this._htfCache.get(symbol);
    const now = new Date();

    if (cached && (now.getTime() - cached.fetched.getTime()) < 15 * 60 * 1000) {
      return cached.ohlcv;
    }

    const ohlcv = await this._exchange.fetchOHLCV(symbol, this._config.htf);
    if (ohlcv) {
      this._htfCache.set(symbol, { ohlcv, fetched: now });
    }
    return ohlcv;
  }

  // ── Daily reset ──

  private _resetDaily(): void {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this._currentDay) {
      log.info({ previousDay: this._currentDay }, 'New trading day');
      this._currentDay = today;
      this._captureLog('info', `New trading day: ${today}`);
    }
  }

  // ── Dashboard helpers ──

  private _bufferSignal(symbol: string, signal: Signal): void {
    this.signals.push({
      time: new Date().toISOString(),
      symbol,
      action: signal.action,
      score: signal.score,
      reason: signal.reason,
      regime: signal.regime,
    });

    // Keep last 50
    while (this.signals.length > 50) {
      this.signals.shift();
    }
  }

  private _captureLog(level: string, message: string): void {
    this.logCapture.push({
      time: new Date().toISOString(),
      level,
      message,
    });

    // Keep last 50
    while (this.logCapture.length > 50) {
      this.logCapture.shift();
    }
  }

  // ── Util ──

  private _sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
