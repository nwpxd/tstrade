import type { OHLCV, AppConfig } from '../../core/types.js';
import { MarketRegime } from '../../core/types.js';

// ── Helper types ──

export interface BollingerResult {
  upper: number[];
  lower: number[];
  mid: number[];
  pctB: number;
  squeeze: boolean;
  bandwidth: number[];
}

// ── Core indicators ──

/**
 * Exponential Moving Average (adjust=false, matching pandas ewm(span, adjust=False).mean()).
 */
export function ema(values: number[], period: number): number[] {
  const result: number[] = new Array(values.length);
  const k = 2 / (period + 1);
  result[0] = values[0];
  for (let i = 1; i < values.length; i++) {
    result[i] = values[i] * k + result[i - 1] * (1 - k);
  }
  return result;
}

/**
 * Simple Moving Average. First (period-1) values are NaN.
 */
export function sma(values: number[], period: number): number[] {
  const result: number[] = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) {
      sum -= values[i - period];
    }
    if (i >= period - 1) {
      result[i] = sum / period;
    }
  }
  return result;
}

/**
 * RSI — returns the last value only. Uses SMA of gains/losses (matching pandas rolling mean).
 */
export function rsi(values: number[], period: number = 14): number {
  if (values.length < period + 1) return 50;

  const deltas: number[] = [];
  for (let i = 1; i < values.length; i++) {
    deltas.push(values[i] - values[i - 1]);
  }

  const gains = deltas.map((d) => Math.max(d, 0));
  const losses = deltas.map((d) => Math.max(-d, 0));

  // Rolling mean of the last `period` values
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = deltas.length - period; i < deltas.length; i++) {
    avgGain += gains[i];
    avgLoss += losses[i];
  }
  avgGain /= period;
  avgLoss /= period;

  if (avgLoss === 0) return 100.0;
  const rs = avgGain / avgLoss;
  return 100.0 - 100.0 / (1.0 + rs);
}

/**
 * Full RSI series using rolling SMA of gains/losses.
 */
export function rsiSeries(values: number[], period: number = 14): number[] {
  const result: number[] = new Array(values.length).fill(NaN);
  if (values.length < period + 1) return result;

  const deltas: number[] = [NaN];
  for (let i = 1; i < values.length; i++) {
    deltas.push(values[i] - values[i - 1]);
  }

  const gains = deltas.map((d) => (isNaN(d) ? NaN : Math.max(d, 0)));
  const losses = deltas.map((d) => (isNaN(d) ? NaN : Math.max(-d, 0)));

  const avgGains = sma(gains.slice(1), period);
  const avgLosses = sma(losses.slice(1), period);

  // avgGains[i] corresponds to deltas index (i+1), which corresponds to values index (i+2)
  // But sma output length = gains.slice(1).length = values.length - 1
  // avgGains[i] valid when i >= period-1, corresponds to values index i+1
  for (let i = 0; i < avgGains.length; i++) {
    if (isNaN(avgGains[i]) || isNaN(avgLosses[i])) continue;
    if (avgLosses[i] === 0) {
      result[i + 1] = 100.0;
    } else {
      const rs = avgGains[i] / avgLosses[i];
      result[i + 1] = 100.0 - 100.0 / (1.0 + rs);
    }
  }

  return result;
}

/**
 * MACD: EMA12 - EMA26, signal = EMA9 of MACD line.
 */
export function macd(values: number[]): {
  line: number;
  signal: number;
  histogram: number;
} {
  const fast = ema(values, 12);
  const slow = ema(values, 26);
  const macdLine: number[] = fast.map((f, i) => f - slow[i]);
  const signalLine = ema(macdLine, 9);
  const hist = macdLine.map((m, i) => m - signalLine[i]);
  const last = values.length - 1;
  return {
    line: macdLine[last],
    signal: signalLine[last],
    histogram: hist[last],
  };
}

/**
 * Average True Range — returns last value.
 */
export function atr(ohlcv: OHLCV[], period: number = 14): number {
  if (ohlcv.length < 2) return 0;

  const tr: number[] = [ohlcv[0].high - ohlcv[0].low];
  for (let i = 1; i < ohlcv.length; i++) {
    const h = ohlcv[i].high;
    const l = ohlcv[i].low;
    const pc = ohlcv[i - 1].close;
    tr.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }

  const atrValues = sma(tr, period);
  return atrValues[atrValues.length - 1] || 0;
}

/**
 * Average Directional Index — returns last value.
 */
export function adx(ohlcv: OHLCV[], period: number = 14): number {
  if (ohlcv.length < period + 1) return 0;

  // True range
  const tr: number[] = [ohlcv[0].high - ohlcv[0].low];
  const plusDM: number[] = [0];
  const minusDM: number[] = [0];

  for (let i = 1; i < ohlcv.length; i++) {
    const h = ohlcv[i].high;
    const l = ohlcv[i].low;
    const ph = ohlcv[i - 1].high;
    const pl = ohlcv[i - 1].low;
    const pc = ohlcv[i - 1].close;

    tr.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));

    const upMove = h - ph;
    const downMove = pl - l;

    plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
  }

  const atrArr = sma(tr, period);
  const plusDMSmooth = sma(plusDM, period);
  const minusDMSmooth = sma(minusDM, period);

  // +DI, -DI
  const plusDI: number[] = new Array(ohlcv.length).fill(NaN);
  const minusDI: number[] = new Array(ohlcv.length).fill(NaN);
  const dx: number[] = new Array(ohlcv.length).fill(NaN);

  for (let i = 0; i < ohlcv.length; i++) {
    if (isNaN(atrArr[i]) || atrArr[i] === 0) continue;
    plusDI[i] = (plusDMSmooth[i] / atrArr[i]) * 100;
    minusDI[i] = (minusDMSmooth[i] / atrArr[i]) * 100;
    const diSum = plusDI[i] + minusDI[i];
    dx[i] = diSum > 0 ? (Math.abs(plusDI[i] - minusDI[i]) / diSum) * 100 : 0;
  }

  // ADX = rolling mean of DX
  const adxArr = sma(dx.filter((v) => !isNaN(v)), period);
  const lastAdx = adxArr[adxArr.length - 1];
  return isNaN(lastAdx) ? 0 : lastAdx;
}

/**
 * Bollinger Bands with squeeze detection.
 */
export function bollingerBands(
  values: number[],
  period: number = 20,
  std: number = 2.0,
): BollingerResult {
  const mid = sma(values, period);

  // Rolling standard deviation (population-style matching pandas default ddof=1)
  const rollingStd: number[] = new Array(values.length).fill(NaN);
  for (let i = period - 1; i < values.length; i++) {
    let sum = 0;
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      sum += values[j];
      sumSq += values[j] * values[j];
    }
    const mean = sum / period;
    // ddof=1 to match pandas
    const variance = (sumSq - period * mean * mean) / (period - 1);
    rollingStd[i] = Math.sqrt(Math.max(0, variance));
  }

  const upper: number[] = new Array(values.length).fill(NaN);
  const lower: number[] = new Array(values.length).fill(NaN);
  const bandwidth: number[] = new Array(values.length).fill(NaN);

  for (let i = 0; i < values.length; i++) {
    if (isNaN(mid[i])) continue;
    upper[i] = mid[i] + rollingStd[i] * std;
    lower[i] = mid[i] - rollingStd[i] * std;
    bandwidth[i] = mid[i] !== 0 ? (upper[i] - lower[i]) / mid[i] : 0;
  }

  const last = values.length - 1;
  const bwCurrent = bandwidth[last] || 0;

  // Average bandwidth over last 50 bars
  let bwAvg = bwCurrent;
  if (values.length >= 50) {
    const bwSma = sma(bandwidth.filter((v) => !isNaN(v)), 50);
    bwAvg = bwSma[bwSma.length - 1] || bwCurrent;
  }

  const price = values[last];
  const bandWidth = (upper[last] || 0) - (lower[last] || 0);
  const pctB =
    bandWidth > 0 ? (price - (lower[last] || 0)) / bandWidth : 0.5;
  const squeeze = bwCurrent < bwAvg * 0.75;

  return { upper, lower, mid, pctB, squeeze, bandwidth };
}

// ── Swing detection ──

function findSwingLows(
  values: number[],
  order: number = 3,
): Array<{ index: number; value: number }> {
  const swings: Array<{ index: number; value: number }> = [];
  for (let i = order; i < values.length - order; i++) {
    let isLow = true;
    for (let j = 1; j <= order; j++) {
      if (!(values[i] < values[i - j] && values[i] < values[i + j])) {
        isLow = false;
        break;
      }
    }
    if (isLow) swings.push({ index: i, value: values[i] });
  }
  return swings;
}

function findSwingHighs(
  values: number[],
  order: number = 3,
): Array<{ index: number; value: number }> {
  const swings: Array<{ index: number; value: number }> = [];
  for (let i = order; i < values.length - order; i++) {
    let isHigh = true;
    for (let j = 1; j <= order; j++) {
      if (!(values[i] > values[i - j] && values[i] > values[i + j])) {
        isHigh = false;
        break;
      }
    }
    if (isHigh) swings.push({ index: i, value: values[i] });
  }
  return swings;
}

/**
 * Detect RSI divergence.
 * Bullish: price makes lower low but RSI makes higher low.
 * Bearish: price makes higher high but RSI makes lower high.
 */
export function detectRsiDivergence(
  closes: number[],
  lookback: number = 30,
  minGap: number = 5,
): 'bullish' | 'bearish' | 'none' {
  if (closes.length < lookback) return 'none';

  const segment = closes.slice(-lookback);
  const rsiArr = rsiSeries(closes);
  const rsiSegment = rsiArr.slice(-lookback);

  // Bullish divergence: swing lows
  const priceLows = findSwingLows(segment);
  const rsiLows = findSwingLows(rsiSegment.filter((v) => !isNaN(v)));

  if (priceLows.length >= 2) {
    const prev = priceLows[priceLows.length - 2];
    const curr = priceLows[priceLows.length - 1];
    if (
      curr.index - prev.index >= minGap &&
      curr.value < prev.value
    ) {
      // Price lower low — check RSI
      const rsiPrev = rsiSegment[prev.index];
      const rsiCurr = rsiSegment[curr.index];
      if (!isNaN(rsiPrev) && !isNaN(rsiCurr) && rsiCurr > rsiPrev) {
        return 'bullish';
      }
    }
  }

  // Bearish divergence: swing highs
  const priceHighs = findSwingHighs(segment);
  const rsiHighs = findSwingHighs(rsiSegment.filter((v) => !isNaN(v)));

  if (priceHighs.length >= 2) {
    const prev = priceHighs[priceHighs.length - 2];
    const curr = priceHighs[priceHighs.length - 1];
    if (
      curr.index - prev.index >= minGap &&
      curr.value > prev.value
    ) {
      // Price higher high — check RSI
      const rsiPrev = rsiSegment[prev.index];
      const rsiCurr = rsiSegment[curr.index];
      if (!isNaN(rsiPrev) && !isNaN(rsiCurr) && rsiCurr < rsiPrev) {
        return 'bearish';
      }
    }
  }

  return 'none';
}

/**
 * Detect market regime based on ADX value and config thresholds.
 */
export function detectRegime(
  adxVal: number,
  config: AppConfig,
): MarketRegime {
  if (adxVal >= config.adxTrendThreshold) return MarketRegime.TRENDING;
  if (adxVal <= config.adxRangeThreshold) return MarketRegime.RANGING;
  return MarketRegime.TRANSITION;
}

/**
 * Higher timeframe trend using EMA21 vs EMA50.
 * Returns "bullish", "bearish", or "neutral".
 */
export function htfTrend(ohlcv: OHLCV[] | null): string {
  if (!ohlcv || ohlcv.length < 50) return 'neutral';

  const closes = ohlcv.map((c) => c.close);
  const ema21 = ema(closes, 21);
  const ema50 = ema(closes, 50);
  const last = closes.length - 1;
  const price = closes[last];
  const e21 = ema21[last];
  const e50 = ema50[last];

  if (e21 > e50 && price > e50) return 'bullish';
  if (e21 < e50 && price < e50) return 'bearish';
  return 'neutral';
}
