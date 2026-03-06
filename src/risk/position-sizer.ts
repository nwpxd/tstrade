import { Decimal } from 'decimal.js';

// ── Fee constants ──

export const FEE_RATE = new Decimal('0.001');

// ── Fee helpers ──

export function buyCost(quantity: Decimal, price: Decimal): Decimal {
  return quantity.mul(price).mul(new Decimal(1).plus(FEE_RATE));
}

export function sellProceeds(quantity: Decimal, price: Decimal): Decimal {
  return quantity.mul(price).mul(new Decimal(1).minus(FEE_RATE));
}

/**
 * Round quantity based on price magnitude:
 *  price >= 10000 → 5 decimals  (e.g. BTC)
 *  price >= 1     → 2 decimals  (e.g. SOL)
 *  price >= 0.01  → 0 decimals  (e.g. SHIB)
 *  else           → 0 decimals
 */
export function roundQuantity(quantity: Decimal, price: Decimal): Decimal {
  const p = price.toNumber();
  let dp: number;
  if (p >= 10_000) dp = 5;
  else if (p >= 1) dp = 2;
  else if (p >= 0.01) dp = 0;
  else dp = 0;
  return quantity.toDecimalPlaces(dp, Decimal.ROUND_DOWN);
}

// ── ATR-based position sizer ──

/**
 * Calculates the position size in USD after fees, given:
 *  - available cash
 *  - dollar risk per trade
 *  - current ATR value
 *  - current price
 *  - ATR stop-loss multiplier (default 2.0)
 *
 * Returns null if the calculated size is too small (< $10) or inputs invalid.
 */
export function positionSizeAtr(
  cash: Decimal,
  riskUsd: number,
  atrValue: number,
  price: number,
  atrSlMult: number = 2.0,
): Decimal | null {
  if (atrValue <= 0 || price <= 0) return null;

  const stopDistance = atrValue * atrSlMult;
  const quantity = riskUsd / stopDistance;
  const sizeUsd = new Decimal(String(quantity * price));

  // Never use more than 90% of cash
  const maxCash = cash.mul(new Decimal('0.90'));
  const cappedSize = Decimal.min(sizeUsd, maxCash);

  // Deduct fees
  const sizeAfterFees = cappedSize.div(new Decimal(1).plus(FEE_RATE));

  // Minimum order size
  if (sizeAfterFees.lt(new Decimal('10'))) return null;

  return sizeAfterFees;
}
