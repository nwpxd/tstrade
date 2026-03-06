import { Decimal } from 'decimal.js';
import type { AppConfig, OHLCV, Signal, TradeRecord } from '../core/types.js';
import { SignalAction, ExchangeType, TradingMode } from '../core/types.js';
import type { IExchange } from '../exchanges/exchange.interface.js';
import type { StrategyContext } from '../strategies/strategy.interface.js';
import { Portfolio } from '../portfolio/portfolio.js';
import { CircuitBreaker } from '../risk/circuit-breaker.js';
import { positionSizeAtr } from '../risk/position-sizer.js';
import { MultiIndicatorStrategy } from '../strategies/binance/multi-indicator.js';
import { createLogger } from '../core/logger.js';

const log = createLogger('backtester');

interface BacktestTrade {
  symbol: string;
  entry: number;
  exit: number;
  pnl: number;
  reason: string;
  entryTime: number;
  exitTime: number;
}

interface DailyEquity {
  date: string;
  value: number;
}

interface BacktestMetrics {
  totalTrades: number;
  winRate: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdown: number;
  maxDrawdownPct: number;
  totalReturn: number;
  totalReturnPct: number;
  avgWin: number;
  avgLoss: number;
  bestTrade: number;
  worstTrade: number;
  bySymbol: Map<string, SymbolMetrics>;
}

interface SymbolMetrics {
  trades: number;
  winRate: number;
  totalPnl: number;
  avgPnl: number;
}

interface GridResult {
  atrSlMult: number;
  atrTpMult: number;
  buyScore: number;
  adxTrendThreshold: number;
  totalReturn: number;
  winRate: number;
  sharpe: number;
  maxDD: number;
  trades: number;
}

export class Backtester {
  private readonly _config: AppConfig;
  private readonly _exchange: IExchange;

  constructor(config: AppConfig, exchange: IExchange) {
    this._config = { ...config, mode: TradingMode.BACKTEST };
    this._exchange = exchange;
  }

  async run(months: number): Promise<void> {
    log.info({ months }, 'Starting backtest');
    console.log(`\n=== BACKTEST: ${months} months ===\n`);

    const { data, dataHTF } = await this._download(months);

    if (data.size === 0) {
      console.log('No data downloaded. Aborting.');
      return;
    }

    const { trades, dailyEquity } = this._simulate(data, dataHTF, this._config);
    const metrics = this._calcMetrics(trades, dailyEquity, this._config.backtestInitialCapital);
    this._printResults(metrics, months);
  }

  async optimize(months: number): Promise<void> {
    log.info({ months }, 'Starting optimization');
    console.log(`\n=== OPTIMIZATION: ${months} months ===\n`);

    const { data, dataHTF } = await this._download(months);

    if (data.size === 0) {
      console.log('No data downloaded. Aborting.');
      return;
    }

    const atrSlMultValues = [1.5, 2.0, 2.5, 3.0];
    const atrTpMultValues = [3.0, 4.0, 5.0, 6.0];
    const buyScoreValues = [0.25, 0.30, 0.35, 0.40, 0.45];
    const adxThresholdValues = [20, 25, 30];

    const totalCombinations =
      atrSlMultValues.length * atrTpMultValues.length *
      buyScoreValues.length * adxThresholdValues.length;

    console.log(`Grid search: ${totalCombinations} combinations\n`);

    const results: GridResult[] = [];
    let done = 0;

    for (const atrSl of atrSlMultValues) {
      for (const atrTp of atrTpMultValues) {
        for (const buyScore of buyScoreValues) {
          for (const adxThresh of adxThresholdValues) {
            const testConfig: AppConfig = {
              ...this._config,
              atrSlMult: atrSl,
              atrTpMult: atrTp,
              buyScore,
              adxTrendThreshold: adxThresh,
            };

            const { trades, dailyEquity } = this._simulate(data, dataHTF, testConfig);
            const metrics = this._calcMetrics(trades, dailyEquity, testConfig.backtestInitialCapital);

            results.push({
              atrSlMult: atrSl,
              atrTpMult: atrTp,
              buyScore,
              adxTrendThreshold: adxThresh,
              totalReturn: metrics.totalReturn,
              winRate: metrics.winRate,
              sharpe: metrics.sharpeRatio,
              maxDD: metrics.maxDrawdownPct,
              trades: metrics.totalTrades,
            });

            done++;
            if (done % 10 === 0) {
              process.stdout.write(`\r  Progress: ${done}/${totalCombinations}`);
            }
          }
        }
      }
    }

    console.log(`\r  Progress: ${done}/${totalCombinations} - DONE\n`);

    // Sort by Sharpe ratio (descending)
    results.sort((a, b) => b.sharpe - a.sharpe);

    console.log('=== TOP 10 PARAMETER SETS (by Sharpe) ===\n');
    console.log(
      'Rank  ATR_SL  ATR_TP  BuyScore  ADX_Thresh  Return     WinRate  Sharpe  MaxDD    Trades'
    );
    console.log('-'.repeat(95));

    for (let i = 0; i < Math.min(10, results.length); i++) {
      const r = results[i];
      console.log(
        `${String(i + 1).padStart(4)}  ` +
        `${r.atrSlMult.toFixed(1).padStart(6)}  ` +
        `${r.atrTpMult.toFixed(1).padStart(6)}  ` +
        `${r.buyScore.toFixed(2).padStart(8)}  ` +
        `${String(r.adxTrendThreshold).padStart(10)}  ` +
        `$${r.totalReturn.toFixed(2).padStart(9)}  ` +
        `${(r.winRate * 100).toFixed(1).padStart(6)}%  ` +
        `${r.sharpe.toFixed(2).padStart(6)}  ` +
        `${r.maxDD.toFixed(1).padStart(5)}%  ` +
        `${String(r.trades).padStart(6)}`
      );
    }
    console.log('');
  }

  // ── Download historical data ──

  private async _download(months: number): Promise<{
    data: Map<string, OHLCV[]>;
    dataHTF: Map<string, OHLCV[]>;
  }> {
    const sinceMs = Date.now() - months * 30 * 24 * 3600 * 1000;
    const data = new Map<string, OHLCV[]>();
    const dataHTF = new Map<string, OHLCV[]>();

    console.log(`Downloading ${this._config.symbols.length} symbols...`);

    for (const symbol of this._config.symbols) {
      try {
        // Main timeframe
        const ohlcv = await this._exchange.fetchOHLCVHistory(symbol, this._config.timeframe, sinceMs);
        if (ohlcv && ohlcv.length > 0) {
          data.set(symbol, ohlcv);
          process.stdout.write(`  ${symbol}: ${ohlcv.length} candles`);
        } else {
          console.log(`  ${symbol}: no data`);
          continue;
        }

        // HTF
        const htf = await this._exchange.fetchOHLCVHistory(symbol, this._config.htf, sinceMs);
        if (htf && htf.length > 0) {
          dataHTF.set(symbol, htf);
          process.stdout.write(` + ${htf.length} HTF\n`);
        } else {
          process.stdout.write('\n');
        }
      } catch (err) {
        console.log(`  ${symbol}: error - ${err}`);
      }
    }

    console.log(`\nDownloaded ${data.size} symbols\n`);
    return { data, dataHTF };
  }

  // ── Simulate walk-forward ──

  private _simulate(
    data: Map<string, OHLCV[]>,
    dataHTF: Map<string, OHLCV[]>,
    config: AppConfig,
  ): { trades: BacktestTrade[]; dailyEquity: DailyEquity[] } {
    const portfolio = new Portfolio(config.backtestInitialCapital);
    const circuitBreaker = new CircuitBreaker(config.circuitBreakerMax);
    const strategy = new MultiIndicatorStrategy();
    const trades: BacktestTrade[] = [];
    const dailyEquity: DailyEquity[] = [];

    // Collect all unique timestamps across all symbols
    const allTimestamps = new Set<number>();
    for (const ohlcv of data.values()) {
      for (const bar of ohlcv) {
        allTimestamps.add(bar.timestamp);
      }
    }
    const sortedTimestamps = Array.from(allTimestamps).sort((a, b) => a - b);

    // Minimum lookback bars needed for indicators
    const minBars = 60;

    // Index maps for fast lookups: symbol -> (timestamp -> index in OHLCV array)
    const indexMaps = new Map<string, Map<number, number>>();
    for (const [symbol, ohlcv] of data) {
      const m = new Map<number, number>();
      for (let i = 0; i < ohlcv.length; i++) {
        m.set(ohlcv[i].timestamp, i);
      }
      indexMaps.set(symbol, m);
    }

    let lastDay = '';

    for (const ts of sortedTimestamps) {
      // Track daily equity
      const day = new Date(ts).toISOString().slice(0, 10);
      if (day !== lastDay) {
        dailyEquity.push({ date: day, value: portfolio.value.toNumber() });
        lastDay = day;
      }

      // Skip if circuit breaker is active
      if (circuitBreaker.isPaused()) continue;

      // Update prices for open positions first
      for (const [symbol, pos] of portfolio.positions) {
        const ohlcv = data.get(symbol);
        const idxMap = indexMaps.get(symbol);
        if (!ohlcv || !idxMap) continue;

        const idx = idxMap.get(ts);
        if (idx === undefined) continue;

        const bar = ohlcv[idx];
        const price = new Decimal(bar.close);
        portfolio.updatePrice(symbol, price);

        // Check stops using high/low for more realistic simulation
        const highPrice = new Decimal(bar.high);
        const lowPrice = new Decimal(bar.low);

        // Check stop-loss with low price
        const stopReason = portfolio.checkStops(symbol, lowPrice);
        if (stopReason) {
          const exitPrice = stopReason === 'stop_loss'
            ? pos.stopLoss.toNumber()
            : pos.takeProfit.toNumber();
          const pnl = portfolio.sell(symbol, new Decimal(exitPrice), stopReason);

          trades.push({
            symbol,
            entry: pos.entry.toNumber(),
            exit: exitPrice,
            pnl: pnl.toNumber(),
            reason: stopReason,
            entryTime: pos.openedAt.getTime(),
            exitTime: ts,
          });

          if (pnl.lt(0)) {
            circuitBreaker.recordStopLoss();
          } else {
            circuitBreaker.recordWin();
          }
          continue;
        }

        // Check take-profit with high price
        const tpReason = portfolio.checkStops(symbol, highPrice);
        if (tpReason) {
          const exitPrice = tpReason === 'take_profit'
            ? pos.takeProfit.toNumber()
            : pos.stopLoss.toNumber();
          const pnl = portfolio.sell(symbol, new Decimal(exitPrice), tpReason);

          trades.push({
            symbol,
            entry: pos.entry.toNumber(),
            exit: exitPrice,
            pnl: pnl.toNumber(),
            reason: tpReason,
            entryTime: pos.openedAt.getTime(),
            exitTime: ts,
          });

          if (pnl.lt(0)) {
            circuitBreaker.recordStopLoss();
          } else {
            circuitBreaker.recordWin();
          }
        }
      }

      // Evaluate signals for each symbol
      for (const [symbol, ohlcv] of data) {
        const idxMap = indexMaps.get(symbol)!;
        const idx = idxMap.get(ts);
        if (idx === undefined || idx < minBars) continue;

        // Slice OHLCV up to current bar (inclusive)
        const slice = ohlcv.slice(0, idx + 1);

        // HTF slice
        const htfOhlcv = dataHTF.get(symbol);
        let htfSlice: OHLCV[] | undefined;
        if (htfOhlcv) {
          const htfEnd = htfOhlcv.findIndex((b) => b.timestamp > ts);
          htfSlice = htfEnd === -1 ? htfOhlcv : htfOhlcv.slice(0, htfEnd);
          if (htfSlice.length < 50) htfSlice = undefined;
        }

        const context: StrategyContext = {
          symbol,
          exchange: ExchangeType.BINANCE,
          config,
          ohlcv: slice,
          ohlcvHTF: htfSlice,
        };

        const signal = strategy.evaluate(context);
        const price = slice[slice.length - 1].close;

        // Execute BUY
        if (
          signal.action === SignalAction.BUY &&
          !portfolio.positions.has(symbol) &&
          portfolio.positions.size < config.maxPositions
        ) {
          const sizeUsd = positionSizeAtr(
            portfolio.cash,
            config.riskPerTradeUsd,
            signal.atr,
            price,
            config.atrSlMult,
          );

          if (sizeUsd) {
            portfolio.buy(symbol, new Decimal(price), sizeUsd, new Decimal(signal.atr), {
              atrSlMult: config.atrSlMult,
              atrTpMult: config.atrTpMult,
              trailPhase1R: config.trailPhase1R,
              trailPhase2R: config.trailPhase2R,
              trailPhase3Atr: config.trailPhase3Atr,
              exchange: ExchangeType.BINANCE,
            });
          }
        }
        // Execute SELL
        else if (signal.action === SignalAction.SELL && portfolio.positions.has(symbol)) {
          const pos = portfolio.positions.get(symbol)!;
          const pnl = portfolio.sell(symbol, new Decimal(price), 'signal_sell');

          trades.push({
            symbol,
            entry: pos.entry.toNumber(),
            exit: price,
            pnl: pnl.toNumber(),
            reason: 'signal_sell',
            entryTime: pos.openedAt.getTime(),
            exitTime: ts,
          });

          if (pnl.lt(0)) {
            circuitBreaker.recordStopLoss();
          } else {
            circuitBreaker.recordWin();
          }
        }
      }
    }

    // Close any remaining positions at last known price
    for (const [symbol, pos] of Array.from(portfolio.positions.entries())) {
      const ohlcv = data.get(symbol);
      if (!ohlcv || ohlcv.length === 0) continue;
      const lastPrice = ohlcv[ohlcv.length - 1].close;
      const pnl = portfolio.sell(symbol, new Decimal(lastPrice), 'backtest_end');
      trades.push({
        symbol,
        entry: pos.entry.toNumber(),
        exit: lastPrice,
        pnl: pnl.toNumber(),
        reason: 'backtest_end',
        entryTime: pos.openedAt.getTime(),
        exitTime: ohlcv[ohlcv.length - 1].timestamp,
      });
    }

    // Final equity point
    dailyEquity.push({
      date: new Date().toISOString().slice(0, 10),
      value: portfolio.value.toNumber(),
    });

    return { trades, dailyEquity };
  }

  // ── Calculate metrics ──

  private _calcMetrics(
    trades: BacktestTrade[],
    dailyEquity: DailyEquity[],
    capital: number,
  ): BacktestMetrics {
    const wins = trades.filter((t) => t.pnl > 0);
    const losses = trades.filter((t) => t.pnl <= 0);

    const totalPnl = trades.reduce((s, t) => s + t.pnl, 0);
    const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));

    // Max drawdown from daily equity
    let peak = capital;
    let maxDD = 0;
    let maxDDPct = 0;
    for (const eq of dailyEquity) {
      if (eq.value > peak) peak = eq.value;
      const dd = peak - eq.value;
      const ddPct = peak > 0 ? (dd / peak) * 100 : 0;
      if (dd > maxDD) maxDD = dd;
      if (ddPct > maxDDPct) maxDDPct = ddPct;
    }

    // Sharpe ratio (annualized from daily returns)
    let sharpe = 0;
    if (dailyEquity.length > 2) {
      const dailyReturns: number[] = [];
      for (let i = 1; i < dailyEquity.length; i++) {
        const prev = dailyEquity[i - 1].value;
        if (prev > 0) {
          dailyReturns.push((dailyEquity[i].value - prev) / prev);
        }
      }
      if (dailyReturns.length > 1) {
        const mean = dailyReturns.reduce((s, r) => s + r, 0) / dailyReturns.length;
        const variance = dailyReturns.reduce((s, r) => s + (r - mean) ** 2, 0) / (dailyReturns.length - 1);
        const stdDev = Math.sqrt(variance);
        if (stdDev > 0) {
          sharpe = (mean / stdDev) * Math.sqrt(252); // Annualized
        }
      }
    }

    // Per-symbol breakdown
    const bySymbol = new Map<string, SymbolMetrics>();
    for (const t of trades) {
      const existing = bySymbol.get(t.symbol) || { trades: 0, winRate: 0, totalPnl: 0, avgPnl: 0 };
      existing.trades += 1;
      existing.totalPnl += t.pnl;
      bySymbol.set(t.symbol, existing);
    }
    for (const [sym, m] of bySymbol) {
      const symTrades = trades.filter((t) => t.symbol === sym);
      const symWins = symTrades.filter((t) => t.pnl > 0).length;
      m.winRate = symTrades.length > 0 ? symWins / symTrades.length : 0;
      m.avgPnl = symTrades.length > 0 ? m.totalPnl / symTrades.length : 0;
    }

    return {
      totalTrades: trades.length,
      winRate: trades.length > 0 ? wins.length / trades.length : 0,
      profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
      sharpeRatio: sharpe,
      maxDrawdown: maxDD,
      maxDrawdownPct: maxDDPct,
      totalReturn: totalPnl,
      totalReturnPct: capital > 0 ? (totalPnl / capital) * 100 : 0,
      avgWin: wins.length > 0 ? grossProfit / wins.length : 0,
      avgLoss: losses.length > 0 ? grossLoss / losses.length : 0,
      bestTrade: trades.length > 0 ? Math.max(...trades.map((t) => t.pnl)) : 0,
      worstTrade: trades.length > 0 ? Math.min(...trades.map((t) => t.pnl)) : 0,
      bySymbol,
    };
  }

  // ── Print results ──

  private _printResults(metrics: BacktestMetrics, months: number): void {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`  BACKTEST RESULTS - ${months} months`);
    console.log(`${'='.repeat(60)}\n`);

    console.log('  Overall Performance');
    console.log(`  ${'-'.repeat(40)}`);
    console.log(`  Total Return:       $${metrics.totalReturn.toFixed(2)} (${metrics.totalReturnPct.toFixed(2)}%)`);
    console.log(`  Total Trades:       ${metrics.totalTrades}`);
    console.log(`  Win Rate:           ${(metrics.winRate * 100).toFixed(1)}%`);
    console.log(`  Profit Factor:      ${metrics.profitFactor === Infinity ? 'Inf' : metrics.profitFactor.toFixed(2)}`);
    console.log(`  Sharpe Ratio:       ${metrics.sharpeRatio.toFixed(2)}`);
    console.log(`  Max Drawdown:       $${metrics.maxDrawdown.toFixed(2)} (${metrics.maxDrawdownPct.toFixed(1)}%)`);
    console.log('');

    console.log('  Trade Statistics');
    console.log(`  ${'-'.repeat(40)}`);
    console.log(`  Avg Win:            $${metrics.avgWin.toFixed(2)}`);
    console.log(`  Avg Loss:           $${metrics.avgLoss.toFixed(2)}`);
    console.log(`  Best Trade:         $${metrics.bestTrade.toFixed(2)}`);
    console.log(`  Worst Trade:        $${metrics.worstTrade.toFixed(2)}`);
    console.log('');

    if (metrics.bySymbol.size > 0) {
      console.log('  Per-Symbol Breakdown');
      console.log(`  ${'-'.repeat(55)}`);
      console.log('  Symbol          Trades  WinRate   Total PnL    Avg PnL');
      console.log(`  ${'-'.repeat(55)}`);

      const sorted = Array.from(metrics.bySymbol.entries())
        .sort((a, b) => b[1].totalPnl - a[1].totalPnl);

      for (const [symbol, m] of sorted) {
        console.log(
          `  ${symbol.padEnd(16)}` +
          `${String(m.trades).padStart(6)}  ` +
          `${(m.winRate * 100).toFixed(1).padStart(6)}%  ` +
          `$${m.totalPnl.toFixed(2).padStart(10)}  ` +
          `$${m.avgPnl.toFixed(2).padStart(8)}`
        );
      }
    }

    console.log(`\n${'='.repeat(60)}\n`);
  }
}
