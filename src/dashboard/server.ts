import Fastify, { type FastifyInstance } from 'fastify';
import fastifyWebsocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'url';
import path from 'path';
import type { Engine } from '../core/engine.js';
import type { DashboardState, PositionView, OHLCV } from '../core/types.js';
import { ema, bollingerBands } from '../strategies/binance/indicators.js';
import { createLogger } from '../core/logger.js';

const log = createLogger('dashboard');

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export class DashboardServer {
  private readonly _engine: Engine;
  private readonly _port: number;
  private _app: FastifyInstance | null = null;
  private _wsInterval: ReturnType<typeof setInterval> | null = null;

  constructor(engine: Engine, port: number) {
    this._engine = engine;
    this._port = port;
  }

  async start(): Promise<void> {
    const app = Fastify({ logger: false });
    this._app = app;

    // Register plugins
    await app.register(fastifyWebsocket);
    await app.register(fastifyStatic, {
      root: path.join(__dirname, 'public'),
      prefix: '/',
    });

    // ── GET / → serve index.html ──
    app.get('/', async (_req, reply) => {
      return reply.sendFile('index.html');
    });

    // ── WebSocket → push state every 2s ──
    app.register(async (fastify) => {
      fastify.get('/ws', { websocket: true }, (socket, _req) => {
        log.info('WebSocket client connected');

        const interval = setInterval(() => {
          try {
            const state = this._buildState();
            socket.send(JSON.stringify(state));
          } catch (err) {
            log.error({ err }, 'Error sending WS state');
          }
        }, 2000);

        socket.on('close', () => {
          clearInterval(interval);
          log.info('WebSocket client disconnected');
        });

        socket.on('error', () => {
          clearInterval(interval);
        });

        // Send initial state immediately
        try {
          socket.send(JSON.stringify(this._buildState()));
        } catch { /* ignore */ }
      });
    });

    // ── GET /api/equity ──
    app.get('/api/equity', async () => {
      return this._engine.portfolio.equityCurve.map((e) => ({
        time: e.time.toISOString(),
        value: e.value.toNumber(),
      }));
    });

    // ── GET /api/trades ──
    app.get('/api/trades', async () => {
      return this._engine.tracker.trades;
    });

    // ── GET /api/ohlcv/:symbol ──
    app.get<{ Params: { symbol: string } }>('/api/ohlcv/:symbol', async (req) => {
      const symbol = decodeURIComponent(req.params.symbol);
      const config = this._engine.config;

      const exchange = (this._engine as unknown as { _exchange: { fetchOHLCV(s: string, tf: string): Promise<OHLCV[] | null> } })._exchange;
      const ohlcv = await exchange.fetchOHLCV(symbol, config.timeframe);

      if (!ohlcv || ohlcv.length === 0) {
        return { candles: [], ema9: [], ema21: [], bb: { upper: [], lower: [], mid: [] } };
      }

      const closes = ohlcv.map((c) => c.close);
      const ema9 = ema(closes, 9);
      const ema21 = ema(closes, 21);
      const bb = bollingerBands(closes, config.bbPeriod, config.bbStd);

      return {
        candles: ohlcv.map((c) => ({
          time: Math.floor(c.timestamp / 1000),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        })),
        ema9: ema9.map((v, i) => ({ time: Math.floor(ohlcv[i].timestamp / 1000), value: v })),
        ema21: ema21.map((v, i) => ({ time: Math.floor(ohlcv[i].timestamp / 1000), value: v })),
        bb: {
          upper: bb.upper.map((v, i) => ({ time: Math.floor(ohlcv[i].timestamp / 1000), value: v })),
          lower: bb.lower.map((v, i) => ({ time: Math.floor(ohlcv[i].timestamp / 1000), value: v })),
          mid: bb.mid.map((v, i) => ({ time: Math.floor(ohlcv[i].timestamp / 1000), value: v })),
        },
      };
    });

    // Start listening
    await app.listen({ port: this._port, host: '0.0.0.0' });
    log.info({ port: this._port }, 'Dashboard server started');
  }

  async stop(): Promise<void> {
    if (this._wsInterval) {
      clearInterval(this._wsInterval);
      this._wsInterval = null;
    }
    if (this._app) {
      await this._app.close();
      this._app = null;
      log.info('Dashboard server stopped');
    }
  }

  private _buildState(): DashboardState {
    const engine = this._engine;
    const portfolio = engine.portfolio;
    const tracker = engine.tracker;
    const cb = engine.circuitBreaker;
    const dll = engine.dailyLossLimit;
    const config = engine.config;

    // Build positions array
    const positions: PositionView[] = [];
    for (const [, pos] of portfolio.positions) {
      const entry = pos.entry.toNumber();
      const current = pos.current.toNumber();
      const cost = pos.cost.toNumber();
      const currentValue = pos.current.mul(pos.quantity).toNumber();
      const pnl = currentValue - cost;
      const pnlPct = cost > 0 ? (pnl / cost) * 100 : 0;

      positions.push({
        symbol: pos.symbol,
        entry,
        current,
        pnl,
        pnlPct,
        stopLoss: pos.stopLoss.toNumber(),
        takeProfit: pos.takeProfit.toNumber(),
        trailPhase: pos.trailPhase,
      });
    }

    // Count trades today
    const today = new Date().toISOString().slice(0, 10);
    const tradesToday = tracker.trades.filter((t) => t.time.startsWith(today)).length;

    const state: DashboardState = {
      portfolio: {
        cash: portfolio.cash.toNumber(),
        exposure: portfolio.exposure.toNumber(),
        value: portfolio.value.toNumber(),
        pnl: portfolio.pnl.toNumber(),
        pnlPct: portfolio.pnlPct.toNumber(),
        initial: portfolio.initial.toNumber(),
      },
      metrics: {
        dailyPnl: dll.dailyPnl.toNumber(),
        tradesToday,
        totalTrades: tracker.totalTrades,
        winRate: tracker.winRate,
        regime: engine.signals.length > 0
          ? engine.signals[engine.signals.length - 1].regime
          : 'unknown',
      },
      circuitBreaker: {
        active: cb.isPaused(),
        remaining: cb.remainingPause,
        consecutiveStops: cb.consecutiveStops,
      },
      positions,
      signals: engine.signals.slice(-20),
      logs: engine.logCapture.slice(-50),
      config: {
        mode: config.mode,
        symbols: config.symbols,
        timeframe: config.timeframe,
        htf: config.htf,
        riskPerTrade: config.riskPerTradeUsd,
        maxPositions: config.maxPositions,
      },
      totalValue: portfolio.value.toNumber(),
    };

    return state;
  }
}
