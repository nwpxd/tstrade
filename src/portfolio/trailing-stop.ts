import { Decimal } from 'decimal.js';
import type { Position } from '../core/types.js';
import { TrailPhase } from '../core/types.js';

export interface TrailingStopResult {
  newStopLoss: Decimal;
  newPhase: TrailPhase;
}

/**
 * 3-phase trailing stop logic:
 *
 *  Phase 1 (profit >= 1R): move stop to breakeven (entry + 0.1*ATR)
 *  Phase 2 (profit >= 2R): trail at 1*ATR behind highest price
 *  Phase 3 (profit >= 4R): trail tight at phase3Atr*ATR behind highest price
 *
 * Always tracks highSinceEntry (mutates position).
 */
export function updateTrailingStop(
  pos: Position,
  currentPrice: Decimal,
): TrailingStopResult {
  // Update high watermark
  if (currentPrice.gt(pos.highSinceEntry)) {
    pos.highSinceEntry = currentPrice;
  }

  const entry = pos.entry;
  const atr = pos.atr;
  const risk1R = pos.risk1R;
  let stopLoss = pos.stopLoss;
  let phase = pos.trailPhase;

  // Guard: if risk1R is zero or negative, no trailing
  if (risk1R.lte(0)) {
    return { newStopLoss: stopLoss, newPhase: phase };
  }

  const profit = currentPrice.sub(entry);
  const rMultiple = profit.div(risk1R);

  const cfg = pos.trailConfig;
  const phase1Threshold = cfg.phase1R;
  const phase2Threshold = cfg.phase2R;
  const phase3Threshold = cfg.phase3Atr; // used as R threshold (e.g., 4R)

  // Phase 3: tight trail
  if (rMultiple.gte(phase3Threshold)) {
    phase = TrailPhase.TIGHT_TRAIL;
    const phase3AtrMult = cfg.phase3Atr; // reuse as multiplier behind high
    const candidateStop = pos.highSinceEntry.sub(atr.mul(phase3AtrMult));
    if (candidateStop.gt(stopLoss)) {
      stopLoss = candidateStop;
    }
  }
  // Phase 2: ATR trail
  else if (rMultiple.gte(phase2Threshold)) {
    phase = TrailPhase.ATR_TRAIL;
    const candidateStop = pos.highSinceEntry.sub(atr);
    if (candidateStop.gt(stopLoss)) {
      stopLoss = candidateStop;
    }
  }
  // Phase 1: breakeven
  else if (rMultiple.gte(phase1Threshold)) {
    phase = TrailPhase.BREAKEVEN;
    const candidateStop = entry.plus(atr.mul(new Decimal('0.1')));
    if (candidateStop.gt(stopLoss)) {
      stopLoss = candidateStop;
    }
  }

  return { newStopLoss: stopLoss, newPhase: phase };
}
