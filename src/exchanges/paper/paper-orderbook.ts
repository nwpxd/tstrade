import { Decimal } from 'decimal.js';
import type { OrderBook, OrderBookLevel } from '../../core/types.js';
import type { GammaClient } from '../polymarket/gamma-client.js';
import { createLogger } from '../../core/logger.js';

const log = createLogger('paper-orderbook');

interface SimulatedPosition {
  tokenId: string;
  side: 'YES' | 'NO';
  size: number;
  avgEntry: number;
}

interface FillResult {
  fillPrice: number;
  filled: boolean;
}

export class PaperOrderBook {
  private readonly _gammaClient: GammaClient;
  private readonly _slippagePct: number;
  private readonly _orderBooks: Map<string, OrderBook> = new Map();
  private readonly _positions: Map<string, SimulatedPosition> = new Map();

  constructor(gammaClient: GammaClient, slippagePct = 1.0) {
    this._gammaClient = gammaClient;
    this._slippagePct = slippagePct;
  }

  // ── Order Book Management ──

  async refreshFromGamma(tokenId: string): Promise<OrderBook | null> {
    try {
      // Fetch real market data to build a reference order book
      const markets = await this._gammaClient.fetchMarkets({ active: true });
      const market = markets.find((m) =>
        m.tokens.some((t) => t.tokenId === tokenId),
      );

      if (!market) {
        log.warn({ tokenId }, 'No market found for token — using empty book');
        return null;
      }

      const token = market.tokens.find((t) => t.tokenId === tokenId);
      if (!token) return null;

      // Build a synthetic order book from the token price
      const midPrice = token.price.toNumber();
      const book = this._buildSyntheticBook(midPrice, market.liquidity);
      this._orderBooks.set(tokenId, book);

      log.info(
        { tokenId, midPrice, bids: book.bids.length, asks: book.asks.length },
        'Order book refreshed from Gamma',
      );

      return book;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error({ error: msg, tokenId }, 'Failed to refresh order book');
      return null;
    }
  }

  // ── Fill Simulation ──

  simulateFill(side: 'BUY' | 'SELL', size: number, tokenId: string): FillResult {
    const book = this._orderBooks.get(tokenId);
    if (!book) {
      log.warn({ tokenId }, 'No order book available — cannot simulate fill');
      return { fillPrice: 0, filled: false };
    }

    // BUY walks the asks, SELL walks the bids
    const levels = side === 'BUY' ? book.asks : book.bids;
    if (levels.length === 0) {
      log.warn({ tokenId, side }, 'No liquidity on %s side', side);
      return { fillPrice: 0, filled: false };
    }

    let remainingSize = size;
    let totalCost = 0;
    let filled = false;

    for (const level of levels) {
      const levelSize = level.size.toNumber();
      const levelPrice = level.price.toNumber();

      if (remainingSize <= levelSize) {
        totalCost += remainingSize * levelPrice;
        remainingSize = 0;
        filled = true;
        break;
      } else {
        totalCost += levelSize * levelPrice;
        remainingSize -= levelSize;
      }
    }

    if (!filled) {
      // Partial fill — use what we got
      if (size - remainingSize > 0) {
        filled = true;
      } else {
        return { fillPrice: 0, filled: false };
      }
    }

    const filledSize = size - remainingSize;
    const avgPrice = totalCost / filledSize;

    // Apply slippage
    const slippageMultiplier = side === 'BUY'
      ? 1 + this._slippagePct / 100
      : 1 - this._slippagePct / 100;
    const fillPrice = Math.max(0, Math.min(1, avgPrice * slippageMultiplier));

    log.info(
      { tokenId, side, size, filledSize, avgPrice, fillPrice, slippage: this._slippagePct },
      'Simulated fill',
    );

    // Update simulated position
    this._updatePosition(tokenId, side, filledSize, fillPrice);

    return { fillPrice, filled: true };
  }

  // ── Position Tracking ──

  getPosition(tokenId: string): SimulatedPosition | undefined {
    return this._positions.get(tokenId);
  }

  getAllPositions(): SimulatedPosition[] {
    return Array.from(this._positions.values());
  }

  clearPositions(): void {
    this._positions.clear();
  }

  // ── Private Helpers ──

  private _buildSyntheticBook(midPrice: number, liquidity: number): OrderBook {
    const levels = 10;
    const spreadPct = 0.02; // 2% spread
    const halfSpread = midPrice * spreadPct / 2;

    const baseLiquidityPerLevel = Math.max(10, liquidity / (levels * 2));

    const bids: OrderBookLevel[] = [];
    const asks: OrderBookLevel[] = [];

    for (let i = 0; i < levels; i++) {
      const offset = halfSpread + i * 0.005;

      const bidPrice = Math.max(0.001, midPrice - offset);
      const askPrice = Math.min(0.999, midPrice + offset);

      // Deeper levels have more size (inverse relationship with price proximity)
      const sizeMult = 1 + i * 0.3;

      bids.push({
        price: new Decimal(bidPrice.toFixed(4)),
        size: new Decimal((baseLiquidityPerLevel * sizeMult).toFixed(2)),
      });

      asks.push({
        price: new Decimal(askPrice.toFixed(4)),
        size: new Decimal((baseLiquidityPerLevel * sizeMult).toFixed(2)),
      });
    }

    return {
      bids,
      asks,
      timestamp: Date.now(),
    };
  }

  private _updatePosition(
    tokenId: string,
    side: 'BUY' | 'SELL',
    size: number,
    price: number,
  ): void {
    const existing = this._positions.get(tokenId);

    if (side === 'BUY') {
      if (existing) {
        const totalSize = existing.size + size;
        const avgEntry = (existing.avgEntry * existing.size + price * size) / totalSize;
        existing.size = totalSize;
        existing.avgEntry = avgEntry;
      } else {
        this._positions.set(tokenId, {
          tokenId,
          side: 'YES', // Default assumption: buying YES tokens
          size,
          avgEntry: price,
        });
      }
    } else {
      // SELL reduces position
      if (existing) {
        existing.size = Math.max(0, existing.size - size);
        if (existing.size === 0) {
          this._positions.delete(tokenId);
        }
      }
    }
  }
}
