import { Decimal } from 'decimal.js';
import type { Position, TrailConfig, ExchangeType, AppConfig } from '../core/types.js';
import { TrailPhase } from '../core/types.js';
import { createLogger } from '../core/logger.js';
import { buyCost, sellProceeds, roundQuantity, FEE_RATE } from '../risk/position-sizer.js';
import { updateTrailingStop } from './trailing-stop.js';
import { savePortfolioState, loadPortfolioState } from './state-persistence.js';

const log = createLogger('portfolio');
const STATE_FILE = 'logs/state.json';
const COOLDOWN_MS = 2 * 3600_000; // 2 hours

export class Portfolio {
  private _cash: Decimal;
  private _initial: Decimal;
  private _positions = new Map<string, Position>();
  private _equityCurve: Array<{ time: Date; value: Decimal }> = [];
  private _cooldowns = new Map<string, Date>(); // symbol -> cooldown-until

  constructor(initialCash: number) {
    this._cash = new Decimal(initialCash);
    this._initial = new Decimal(initialCash);
  }

  // ── Getters ──

  get cash(): Decimal {
    return this._cash;
  }

  get initial(): Decimal {
    return this._initial;
  }

  get positions(): Map<string, Position> {
    return this._positions;
  }

  get equityCurve(): Array<{ time: Date; value: Decimal }> {
    return this._equityCurve;
  }

  /** Total exposure (sum of current_price * quantity for all positions) */
  get exposure(): Decimal {
    let total = new Decimal(0);
    for (const pos of this._positions.values()) {
      total = total.plus(pos.current.mul(pos.quantity));
    }
    return total;
  }

  /** Total portfolio value = cash + exposure */
  get value(): Decimal {
    return this._cash.plus(this.exposure);
  }

  /** Absolute PnL */
  get pnl(): Decimal {
    return this.value.sub(this._initial);
  }

  /** PnL as percentage */
  get pnlPct(): Decimal {
    if (this._initial.isZero()) return new Decimal(0);
    return this.pnl.div(this._initial).mul(100);
  }

  // ── Trading ──

  /**
   * Open a buy position. Returns true if successful.
   *
   * @param symbol - Trading pair
   * @param price - Fill price (Decimal)
   * @param sizeUsd - Position size in USD (Decimal, after fees)
   * @param atr - ATR value (Decimal)
   * @param config - { atrSlMult, atrTpMult, trailPhase1R, trailPhase2R, trailPhase3Atr, exchange }
   */
  buy(
    symbol: string,
    price: Decimal,
    sizeUsd: Decimal,
    atr: Decimal,
    config: {
      atrSlMult: number;
      atrTpMult: number;
      trailPhase1R: number;
      trailPhase2R: number;
      trailPhase3Atr: number;
      exchange: ExchangeType;
    },
  ): boolean {
    // Calculate quantity from sizeUsd / price
    const rawQty = sizeUsd.div(price);
    const quantity = roundQuantity(rawQty, price);

    if (quantity.lte(0)) {
      log.warn({ symbol, sizeUsd: sizeUsd.toNumber() }, 'Buy rejected: quantity rounds to zero');
      return false;
    }

    // Actual cost including fees
    const cost = buyCost(quantity, price);

    if (cost.gt(this._cash)) {
      log.warn(
        { symbol, cost: cost.toNumber(), cash: this._cash.toNumber() },
        'Buy rejected: insufficient cash',
      );
      return false;
    }

    this._cash = this._cash.sub(cost);

    const stopDistance = atr.mul(new Decimal(String(config.atrSlMult)));
    const stopLoss = price.sub(stopDistance);
    const takeProfit = price.plus(atr.mul(new Decimal(String(config.atrTpMult))));
    const risk1R = stopDistance;

    const trailConfig: TrailConfig = {
      phase1R: new Decimal(String(config.trailPhase1R)),
      phase2R: new Decimal(String(config.trailPhase2R)),
      phase3Atr: new Decimal(String(config.trailPhase3Atr)),
    };

    const pos: Position = {
      symbol,
      exchange: config.exchange,
      entry: price,
      quantity,
      cost,
      current: price,
      highSinceEntry: price,
      stopLoss,
      takeProfit,
      atr,
      risk1R,
      trailPhase: TrailPhase.NONE,
      trailConfig,
      openedAt: new Date(),
    };

    this._positions.set(symbol, pos);
    log.info(
      {
        symbol,
        price: price.toNumber(),
        qty: quantity.toNumber(),
        stopLoss: stopLoss.toNumber(),
        takeProfit: takeProfit.toNumber(),
        cost: cost.toNumber(),
      },
      'Position opened',
    );

    return true;
  }

  /**
   * Close a position. Returns the realized PnL (Decimal).
   *
   * @param symbol - Trading pair
   * @param price - Fill price (Decimal)
   * @param reason - Reason for closing (e.g., 'stop_loss', 'take_profit', 'signal')
   */
  sell(symbol: string, price: Decimal, reason: string): Decimal {
    const pos = this._positions.get(symbol);
    if (!pos) {
      log.warn({ symbol }, 'Sell rejected: no position');
      return new Decimal(0);
    }

    const proceeds = sellProceeds(pos.quantity, price);
    const pnl = proceeds.sub(pos.cost);

    this._cash = this._cash.plus(proceeds);
    this._positions.delete(symbol);

    // Set cooldown if closed by stop-loss
    if (reason.includes('stop')) {
      this._cooldowns.set(symbol, new Date(Date.now() + COOLDOWN_MS));
    }

    log.info(
      {
        symbol,
        price: price.toNumber(),
        pnl: pnl.toNumber(),
        reason,
      },
      'Position closed',
    );

    return pnl;
  }

  /**
   * Update the current price for a position and run trailing stop logic.
   */
  updatePrice(symbol: string, price: Decimal): void {
    const pos = this._positions.get(symbol);
    if (!pos) return;

    pos.current = price;

    const { newStopLoss, newPhase } = updateTrailingStop(pos, price);
    pos.stopLoss = newStopLoss;
    pos.trailPhase = newPhase;
  }

  /**
   * Check if price has hit stop-loss or take-profit.
   * Returns 'stop_loss', 'take_profit', or null.
   */
  checkStops(symbol: string, price: Decimal): string | null {
    const pos = this._positions.get(symbol);
    if (!pos) return null;

    if (price.lte(pos.stopLoss)) return 'stop_loss';
    if (price.gte(pos.takeProfit)) return 'take_profit';
    return null;
  }

  /**
   * Returns true if the symbol is on cooldown (2h after stop-loss).
   */
  isOnCooldown(symbol: string): boolean {
    const until = this._cooldowns.get(symbol);
    if (!until) return false;
    if (new Date() >= until) {
      this._cooldowns.delete(symbol);
      return false;
    }
    return true;
  }

  /**
   * Append current portfolio value to the equity curve.
   */
  recordEquity(): void {
    this._equityCurve.push({ time: new Date(), value: this.value });
  }

  // ── Persistence ──

  saveState(): void {
    savePortfolioState(
      STATE_FILE,
      this._cash,
      this._initial,
      this._positions,
      this._equityCurve,
      this._cooldowns,
    );
  }

  loadState(): void {
    const state = loadPortfolioState(STATE_FILE);
    if (!state) return;

    this._cash = state.cash;
    this._initial = state.initial;
    this._positions = state.positions;
    this._equityCurve = state.equityCurve;
    this._cooldowns = state.cooldowns;
  }
}
