import type { Position } from '../core/types.js';

/**
 * Simple correlation guard: limits the number of alt positions
 * when BTC/USDT is already held.
 *
 * Rules:
 *  - BTC/USDT is always allowed
 *  - If BTC/USDT is not in positions, any symbol is allowed
 *  - Otherwise, count alt positions (non-BTC) and check against maxCorrelated
 */
export function checkCorrelation(
  symbol: string,
  positions: Map<string, Position> | Record<string, unknown>,
  maxCorrelated: number = 2,
): boolean {
  // BTC/USDT is always allowed
  if (symbol === 'BTC/USDT') return true;

  // Normalize to check for key existence
  const hasKey = positions instanceof Map
    ? (key: string) => positions.has(key)
    : (key: string) => key in positions;

  const keys = positions instanceof Map
    ? Array.from(positions.keys())
    : Object.keys(positions);

  // If BTC/USDT not in positions, allow anything
  if (!hasKey('BTC/USDT')) return true;

  // Count alt (non-BTC) positions
  const altCount = keys.filter((s) => s !== 'BTC/USDT').length;
  return altCount < maxCorrelated;
}
