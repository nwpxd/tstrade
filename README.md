# TS Trade Bot

TypeScript trading bot supporting **Binance spot trading** and **Polymarket prediction markets**.

## Features

### Binance
- Multi-indicator strategy: EMA crossover, RSI, MACD, ADX, Bollinger Bands
- ATR-based position sizing and dynamic stop-loss/take-profit
- 3-phase progressive trailing stops
- Market regime detection (trending/ranging/transition)
- Higher timeframe trend confirmation (4h)

### Polymarket
- **Event-driven strategy** — trade prediction markets based on probability edge
- **Market-making** — spread trading on prediction market order books
- **Copy-trading** — mirror whale wallet activity

### Risk Management
- Circuit breaker (3 consecutive stop-losses → 4h pause)
- Daily loss limit (5% halt)
- Correlation guard (max altcoins when BTC held)
- Polymarket: budget isolation, liquidity checks, category correlation, time-to-resolution guard

### Infrastructure
- Web dashboard with TradingView charts + WebSocket live updates
- Backtester with grid search parameter optimizer
- Discord notifications
- State persistence for crash recovery
- Paper / Live / Dry-run modes

## Quick Start

```bash
npm install
```

### Paper Mode (no API keys needed)
```bash
npx tsx src/index.ts --limit 1000
```

### With Dashboard
```bash
npx tsx src/index.ts --limit 1000 --dashboard
# Open http://localhost:8080
```

### Backtest
```bash
npx tsx src/index.ts --backtest --months 6
```

### Optimizer
```bash
npx tsx src/index.ts --optimize --months 6
```

### Live Trading
```bash
# Create .env file first
cp .env.example .env
# Add your Binance API keys to .env

npx tsx src/index.ts --limit 1000 --live
```

### Dry Run (live data, no real orders)
```bash
npx tsx src/index.ts --limit 1000 --live --dry-run
```

## CLI Options

| Flag | Description | Default |
|------|-------------|---------|
| `--limit <n>` | Capital in USD | 1000 |
| `--config <path>` | Config file | config.yaml |
| `--live` | Live trading mode | off |
| `--dry-run` | Live data, no real orders | off |
| `--dashboard` | Enable web dashboard | off |
| `--port <n>` | Dashboard port | 8080 |
| `--backtest` | Run backtester | off |
| `--optimize` | Run parameter optimizer | off |
| `--months <n>` | Backtest/optimize months | 6 |

## Configuration

Edit `config.yaml` to customize symbols, timeframes, risk parameters, and strategy thresholds.

For Polymarket, uncomment the `polymarket` section in `config.yaml` and add `POLYMARKET_PRIVATE_KEY` to `.env`.

## Project Structure

```
src/
  index.ts                        # CLI entry point
  config.ts                       # YAML + .env config loader
  core/
    engine.ts                     # Main trading loop orchestrator
    types.ts                      # All TypeScript interfaces/enums
    event-bus.ts                  # Typed event system
    logger.ts                     # Pino structured logging
  exchanges/
    exchange.interface.ts         # IExchange contract
    binance/adapter.ts            # Binance via CCXT
    polymarket/adapter.ts         # Polymarket CLOB API
    polymarket/gamma-client.ts    # Market discovery API
    polymarket/ws.ts              # Real-time WebSocket
    paper/paper-exchange.ts       # Paper mode (simulated fills)
    paper/paper-orderbook.ts      # Polymarket order book sim
  strategies/
    strategy.interface.ts         # IStrategy contract
    registry.ts                   # Strategy registry
    binance/indicators.ts         # EMA, RSI, MACD, ADX, ATR, BB
    binance/multi-indicator.ts    # Composite signal scoring
    polymarket/event-driven.ts    # Probability edge trading
    polymarket/market-making.ts   # Spread trading
    polymarket/copy-trading.ts    # Whale tracking
  risk/
    risk-manager.ts               # Composes all risk guards
    position-sizer.ts             # ATR-based sizing
    circuit-breaker.ts            # Consecutive loss pause
    correlation-guard.ts          # Cross-position limits
    daily-loss-limit.ts           # Daily drawdown halt
    poly-risk.ts                  # Prediction market guards
  portfolio/
    portfolio.ts                  # Position state management
    trailing-stop.ts              # 3-phase progressive trailing
    state-persistence.ts          # JSON crash recovery
  tracking/tracker.ts             # Trade history & metrics
  notifications/discord.ts        # Discord webhook alerts
  backtest/backtester.ts          # Historical simulation + optimizer
  dashboard/
    server.ts                     # Fastify + WebSocket server
    public/index.html             # TradingView charts UI
```

## Paper-to-Real Roadmap

1. Run paper mode for 2+ weeks, validate signals
2. Run backtests to tune parameters
3. Binance dry-run → then live with small capital ($100)
4. Polymarket paper → then live with $50 USDC on Polygon
5. Scale based on performance: $50 → $100 → $200 → $500

## License

MIT
