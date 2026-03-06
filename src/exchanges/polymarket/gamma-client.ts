import { Decimal } from 'decimal.js';
import type { PolymarketCondition, PolymarketToken } from '../../core/types.js';
import { createLogger } from '../../core/logger.js';

const log = createLogger('gamma');

const BASE_URL = 'https://gamma-api.polymarket.com';

interface GammaEventParams {
  active?: boolean;
  closed?: boolean;
  limit?: number;
  offset?: number;
}

interface GammaMarketParams {
  active?: boolean;
}

interface GammaRawToken {
  token_id?: string;
  outcome?: string;
  price?: number | string;
}

interface GammaRawMarket {
  condition_id?: string;
  question_id?: string;
  question?: string;
  slug?: string;
  outcomes?: string[] | string;
  tokens?: GammaRawToken[];
  end_date_iso?: string;
  volume?: number | string;
  liquidity?: number | string;
  category?: string;
  active?: boolean;
  closed?: boolean;
}

export class GammaClient {
  private readonly _baseUrl: string;

  constructor(baseUrl?: string) {
    this._baseUrl = baseUrl ?? BASE_URL;
  }

  // ── Public API ──

  async fetchEvents(params?: GammaEventParams): Promise<PolymarketCondition[]> {
    const qs = this._buildQueryString(params);
    const url = `${this._baseUrl}/events${qs}`;
    log.info({ url }, 'Fetching events from Gamma API');

    try {
      const response = await fetch(url);
      if (!response.ok) {
        log.error({ status: response.status }, 'Gamma API /events returned error');
        return [];
      }

      const data = (await response.json()) as GammaRawMarket[];
      const results = data
        .map((item) => this._mapToCondition(item))
        .filter((c): c is PolymarketCondition => c !== null);

      log.info('Fetched %d events from Gamma API', results.length);
      return results;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error({ error: msg }, 'Failed to fetch events');
      return [];
    }
  }

  async fetchMarkets(params?: GammaMarketParams): Promise<PolymarketCondition[]> {
    const qs = this._buildQueryString(params);
    const url = `${this._baseUrl}/markets${qs}`;
    log.info({ url }, 'Fetching markets from Gamma API');

    try {
      const response = await fetch(url);
      if (!response.ok) {
        log.error({ status: response.status }, 'Gamma API /markets returned error');
        return [];
      }

      const data = (await response.json()) as GammaRawMarket[];
      const results = data
        .map((item) => this._mapToCondition(item))
        .filter((c): c is PolymarketCondition => c !== null);

      log.info('Fetched %d markets from Gamma API', results.length);
      return results;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error({ error: msg }, 'Failed to fetch markets');
      return [];
    }
  }

  async fetchMarketBySlug(slug: string): Promise<PolymarketCondition | null> {
    const url = `${this._baseUrl}/markets?slug=${encodeURIComponent(slug)}`;
    log.info({ slug }, 'Fetching market by slug');

    try {
      const response = await fetch(url);
      if (!response.ok) {
        log.error({ status: response.status, slug }, 'Gamma API slug lookup failed');
        return null;
      }

      const data = (await response.json()) as GammaRawMarket[];
      if (!Array.isArray(data) || data.length === 0) {
        log.warn({ slug }, 'No market found for slug');
        return null;
      }

      return this._mapToCondition(data[0]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error({ error: msg, slug }, 'Failed to fetch market by slug');
      return null;
    }
  }

  // ── Internal Mapping ──

  private _mapToCondition(raw: GammaRawMarket): PolymarketCondition | null {
    if (!raw.condition_id && !raw.question_id) {
      return null;
    }

    const outcomes = this._parseOutcomes(raw.outcomes);
    const tokens = this._parseTokens(raw.tokens, outcomes);

    return {
      conditionId: raw.condition_id ?? '',
      questionId: raw.question_id ?? '',
      question: raw.question ?? '',
      slug: raw.slug ?? '',
      outcomes,
      tokens,
      endDate: raw.end_date_iso ? new Date(raw.end_date_iso) : new Date(0),
      volume: Number(raw.volume ?? 0),
      liquidity: Number(raw.liquidity ?? 0),
      category: raw.category ?? 'unknown',
      active: raw.active ?? !(raw.closed ?? false),
    };
  }

  private _parseOutcomes(raw: string[] | string | undefined): string[] {
    if (!raw) return ['Yes', 'No'];
    if (Array.isArray(raw)) return raw;

    // Sometimes the API returns a JSON-encoded string
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : ['Yes', 'No'];
    } catch {
      return ['Yes', 'No'];
    }
  }

  private _parseTokens(raw: GammaRawToken[] | undefined, outcomes: string[]): PolymarketToken[] {
    if (!raw || !Array.isArray(raw)) {
      // Return placeholder tokens with zero prices
      return outcomes.map((outcome, i) => ({
        tokenId: '',
        outcome,
        price: new Decimal(0),
        side: (i === 0 ? 'YES' : 'NO') as 'YES' | 'NO',
      }));
    }

    return raw.map((t, i) => ({
      tokenId: t.token_id ?? '',
      outcome: t.outcome ?? outcomes[i] ?? `Outcome ${i}`,
      price: new Decimal(t.price ?? 0),
      side: (i === 0 ? 'YES' : 'NO') as 'YES' | 'NO',
    }));
  }

  private _buildQueryString(params?: Record<string, unknown> | GammaEventParams | GammaMarketParams): string {
    if (!params) return '';

    const parts: string[] = [];
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
      }
    }

    return parts.length > 0 ? `?${parts.join('&')}` : '';
  }
}
