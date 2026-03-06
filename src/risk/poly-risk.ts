import type { PolymarketCondition, PolymarketPosition } from '../core/types.js';
import { createLogger } from '../core/logger.js';

const log = createLogger('poly-risk');

interface PolyRiskParams {
  budget: number;
  deployed: number;
  maxPerMarket: number;
  minLiquidity: number;
  maxOpenPositions?: number;
  proposedSize?: number;
  position?: PolymarketPosition;
  market?: PolymarketCondition;
  openPositions?: PolymarketPosition[];
}

interface RiskResult {
  allowed: boolean;
  reason: string;
}

export function checkPolyRisk(params: PolyRiskParams): RiskResult {
  const {
    budget,
    deployed,
    maxPerMarket,
    minLiquidity,
    maxOpenPositions = 10,
    proposedSize = 0,
    position,
    market,
    openPositions = [],
  } = params;

  // ── Guard 1: Budget remaining ──
  const remaining = budget - deployed;
  if (remaining <= 0) {
    const msg = `Budget exhausted: deployed $${deployed.toFixed(2)} of $${budget.toFixed(2)}`;
    log.warn(msg);
    return { allowed: false, reason: msg };
  }

  if (proposedSize > remaining) {
    const msg = `Proposed size $${proposedSize.toFixed(2)} exceeds remaining budget $${remaining.toFixed(2)}`;
    log.warn(msg);
    return { allowed: false, reason: msg };
  }

  // ── Guard 2: Max per market ──
  if (proposedSize > maxPerMarket) {
    const msg = `Proposed size $${proposedSize.toFixed(2)} exceeds max per market $${maxPerMarket.toFixed(2)}`;
    log.warn(msg);
    return { allowed: false, reason: msg };
  }

  // Check existing exposure in same market
  if (position && market) {
    const existingExposure = position.size.toNumber() * position.avgEntry.toNumber();
    if (existingExposure + proposedSize > maxPerMarket) {
      const msg = `Total exposure $${(existingExposure + proposedSize).toFixed(2)} would exceed max per market $${maxPerMarket.toFixed(2)}`;
      log.warn(msg);
      return { allowed: false, reason: msg };
    }
  }

  // ── Guard 3: Liquidity check ──
  if (market && market.liquidity < minLiquidity) {
    const msg = `Market liquidity $${market.liquidity.toFixed(2)} below minimum $${minLiquidity.toFixed(2)}`;
    log.warn(msg);
    return { allowed: false, reason: msg };
  }

  // ── Guard 4: Max open positions ──
  if (openPositions.length >= maxOpenPositions) {
    const msg = `Max open positions reached: ${openPositions.length}/${maxOpenPositions}`;
    log.warn(msg);
    return { allowed: false, reason: msg };
  }

  // ── Guard 5: Time to resolution ──
  if (market) {
    const endMs = market.endDate.getTime();
    if (endMs > 0) {
      const hoursToEnd = (endMs - Date.now()) / (1000 * 60 * 60);
      if (hoursToEnd < 1 && hoursToEnd >= 0) {
        const msg = `Market resolves in ${(hoursToEnd * 60).toFixed(0)} minutes — too close to resolution`;
        log.warn(msg);
        return { allowed: false, reason: msg };
      }
    }
  }

  // ── Guard 6: Category correlation ──
  if (market && openPositions.length > 0) {
    const maxSameCategory = 2;
    const sameCategoryCount = openPositions.filter((p) => {
      // Match category by checking the question prefix or explicit category
      // We need the market info for each position; use conditionId as proxy
      return _findCategoryForPosition(p, market.category);
    }).length;

    if (sameCategoryCount >= maxSameCategory) {
      const msg = `Already ${sameCategoryCount} positions in category "${market.category}" (max ${maxSameCategory})`;
      log.warn(msg);
      return { allowed: false, reason: msg };
    }
  }

  log.info(
    {
      budget,
      deployed,
      remaining,
      proposedSize,
      openPositions: openPositions.length,
      market: market?.question?.slice(0, 40),
    },
    'Risk check passed',
  );

  return { allowed: true, reason: '' };
}

// Helper to check if a position belongs to a given category.
// In a full implementation, this would look up each position's market metadata.
// For now, we use a simple heuristic based on question keywords.
function _findCategoryForPosition(position: PolymarketPosition, targetCategory: string): boolean {
  if (!targetCategory || targetCategory === 'unknown') return false;

  // Simple heuristic: check if the position's question contains category keywords
  const question = position.question.toLowerCase();
  const category = targetCategory.toLowerCase();

  // Match on common category terms
  const categoryKeywords: Record<string, string[]> = {
    politics: ['election', 'president', 'congress', 'senate', 'vote', 'political'],
    crypto: ['bitcoin', 'ethereum', 'crypto', 'token', 'blockchain', 'defi'],
    sports: ['game', 'match', 'tournament', 'championship', 'nfl', 'nba', 'mlb'],
    finance: ['stock', 'market', 'fed', 'interest rate', 'inflation', 'gdp'],
    tech: ['ai', 'apple', 'google', 'microsoft', 'launch', 'release'],
    entertainment: ['oscar', 'grammy', 'movie', 'show', 'album'],
  };

  const keywords = categoryKeywords[category] ?? [category];
  return keywords.some((kw) => question.includes(kw));
}
