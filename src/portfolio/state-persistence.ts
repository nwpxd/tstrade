import { Decimal } from 'decimal.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'fs';
import { dirname } from 'path';
import type { Position, TrailConfig } from '../core/types.js';
import { TrailPhase } from '../core/types.js';
import { createLogger } from '../core/logger.js';

const log = createLogger('state-persistence');

// ── Serialized shapes ──

interface SerializedPosition {
  symbol: string;
  exchange: string;
  entry: string;
  quantity: string;
  cost: string;
  current: string;
  highSinceEntry: string;
  stopLoss: string;
  takeProfit: string;
  atr: string;
  risk1R: string;
  trailPhase: number;
  trailConfig: {
    phase1R: string;
    phase2R: string;
    phase3Atr: string;
  };
  openedAt: string;
}

interface SerializedState {
  cash: string;
  initial: string;
  positions: SerializedPosition[];
  equityCurve: Array<{ time: string; value: string }>;
  cooldowns: Array<{ symbol: string; until: string }>;
}

// ── Save ──

export function savePortfolioState(
  filePath: string,
  cash: Decimal,
  initial: Decimal,
  positions: Map<string, Position>,
  equityCurve: Array<{ time: Date; value: Decimal }>,
  cooldowns: Map<string, Date>,
): void {
  try {
    const dir = dirname(filePath);
    mkdirSync(dir, { recursive: true });

    const state: SerializedState = {
      cash: cash.toString(),
      initial: initial.toString(),
      positions: Array.from(positions.entries()).map(([, pos]) => ({
        symbol: pos.symbol,
        exchange: pos.exchange,
        entry: pos.entry.toString(),
        quantity: pos.quantity.toString(),
        cost: pos.cost.toString(),
        current: pos.current.toString(),
        highSinceEntry: pos.highSinceEntry.toString(),
        stopLoss: pos.stopLoss.toString(),
        takeProfit: pos.takeProfit.toString(),
        atr: pos.atr.toString(),
        risk1R: pos.risk1R.toString(),
        trailPhase: pos.trailPhase,
        trailConfig: {
          phase1R: pos.trailConfig.phase1R.toString(),
          phase2R: pos.trailConfig.phase2R.toString(),
          phase3Atr: pos.trailConfig.phase3Atr.toString(),
        },
        openedAt: pos.openedAt.toISOString(),
      })),
      equityCurve: equityCurve.map((e) => ({
        time: e.time.toISOString(),
        value: e.value.toString(),
      })),
      cooldowns: Array.from(cooldowns.entries()).map(([symbol, until]) => ({
        symbol,
        until: until.toISOString(),
      })),
    };

    writeFileSync(filePath, JSON.stringify(state, null, 2));
    log.info({ filePath, positions: positions.size }, 'Portfolio state saved');
  } catch (err) {
    log.error({ err }, 'Failed to save portfolio state');
  }
}

// ── Load ──

export interface LoadedState {
  cash: Decimal;
  initial: Decimal;
  positions: Map<string, Position>;
  equityCurve: Array<{ time: Date; value: Decimal }>;
  cooldowns: Map<string, Date>;
}

export function loadPortfolioState(filePath: string): LoadedState | null {
  try {
    if (!existsSync(filePath)) return null;

    const raw: SerializedState = JSON.parse(readFileSync(filePath, 'utf-8'));

    const positions = new Map<string, Position>();
    for (const p of raw.positions) {
      const trailConfig: TrailConfig = {
        phase1R: new Decimal(p.trailConfig.phase1R),
        phase2R: new Decimal(p.trailConfig.phase2R),
        phase3Atr: new Decimal(p.trailConfig.phase3Atr),
      };

      positions.set(p.symbol, {
        symbol: p.symbol,
        exchange: p.exchange as Position['exchange'],
        entry: new Decimal(p.entry),
        quantity: new Decimal(p.quantity),
        cost: new Decimal(p.cost),
        current: new Decimal(p.current),
        highSinceEntry: new Decimal(p.highSinceEntry),
        stopLoss: new Decimal(p.stopLoss),
        takeProfit: new Decimal(p.takeProfit),
        atr: new Decimal(p.atr),
        risk1R: new Decimal(p.risk1R),
        trailPhase: p.trailPhase as TrailPhase,
        trailConfig,
        openedAt: new Date(p.openedAt),
      });
    }

    const equityCurve = (raw.equityCurve ?? []).map((e) => ({
      time: new Date(e.time),
      value: new Decimal(e.value),
    }));

    const cooldowns = new Map<string, Date>();
    for (const c of raw.cooldowns ?? []) {
      cooldowns.set(c.symbol, new Date(c.until));
    }

    log.info({ cash: raw.cash, positions: positions.size }, 'Portfolio state loaded');
    return {
      cash: new Decimal(raw.cash),
      initial: new Decimal(raw.initial),
      positions,
      equityCurve,
      cooldowns,
    };
  } catch (err) {
    log.error({ err }, 'Failed to load portfolio state');
    return null;
  }
}
