import {
  ExchangeType,
  SignalAction,
  MarketRegime,
} from '../../core/types.js';
import type { OHLCV, Signal, AppConfig } from '../../core/types.js';
import type { IStrategy, StrategyContext } from '../strategy.interface.js';
import {
  ema,
  sma,
  rsi,
  macd,
  atr,
  adx,
  bollingerBands,
  detectRsiDivergence,
  detectRegime,
  htfTrend,
} from './indicators.js';

function hold(reason: string, atrVal: number = 0, regime: MarketRegime = MarketRegime.UNKNOWN, htf: string = 'neutral'): Signal {
  return {
    action: SignalAction.HOLD,
    score: 0,
    reason,
    atr: atrVal,
    regime,
    htfTrend: htf,
  };
}

export class MultiIndicatorStrategy implements IStrategy {
  readonly name = 'multi-indicator';
  readonly exchange = ExchangeType.BINANCE;

  evaluate(context: StrategyContext): Signal {
    const { config, ohlcv, ohlcvHTF } = context;

    if (!ohlcv || ohlcv.length < 50) {
      return hold('not enough data');
    }

    const closes = ohlcv.map((c) => c.close);
    const volumes = ohlcv.map((c) => c.volume);
    const price = closes[closes.length - 1];
    const currentAtr = atr(ohlcv);

    // ── Volume filter ──
    const avgVolArr = sma(volumes, 20);
    const avgVol = avgVolArr[avgVolArr.length - 1] || 0;
    const volRatio = avgVol > 0 ? volumes[volumes.length - 1] / avgVol : 1.0;

    if (volRatio < config.minVolumeRatio) {
      return hold('low volume', currentAtr);
    }

    // ── Market regime ──
    const adxVal = adx(ohlcv, config.adxPeriod);
    const regime = detectRegime(adxVal, config);

    // ── HTF trend ──
    const htf = htfTrend(ohlcvHTF ?? null);

    // ── Bollinger Bands ──
    const bb = bollingerBands(closes, config.bbPeriod, config.bbStd);

    // ── EMAs ──
    const ema9 = ema(closes, 9);
    const ema21 = ema(closes, 21);
    const ema50 = ema(closes, 50);

    const last = closes.length - 1;
    const e9 = ema9[last];
    const e21v = ema21[last];
    const e50v = ema50[last];
    const e9Prev = ema9[last - 1];
    const e21Prev = ema21[last - 1];

    const uptrend = price > e50v;
    const strongUptrend = e9 > e21v && e21v > e50v;

    // ── EMA crossover score (max 0.40) ──
    const crossBull = e9Prev <= e21Prev && e9 > e21v;
    const crossBear = e9Prev >= e21Prev && e9 < e21v;

    let crossScore: number;
    if (crossBull) crossScore = 0.40;
    else if (e9 > e21v) crossScore = 0.15;
    else if (crossBear) crossScore = -0.40;
    else crossScore = -0.15;

    // ── RSI score (max 0.25) ──
    const r = rsi(closes);
    let rsiScore: number;
    if (r < 30) rsiScore = 0.25;
    else if (r < 40) rsiScore = 0.12;
    else if (r > 70) rsiScore = -0.25;
    else if (r > 60) rsiScore = -0.12;
    else rsiScore = 0.0;

    // Divergence bonus
    const divergence = detectRsiDivergence(closes);
    if (divergence === 'bullish') rsiScore += 0.10;
    else if (divergence === 'bearish') rsiScore -= 0.10;

    // ── MACD score (max 0.20) ──
    const { histogram: hist } = macd(closes);
    // Need previous histogram to detect increasing/decreasing
    const closesMinusOne = closes.slice(0, -1);
    let prevHist = 0;
    if (closesMinusOne.length >= 26) {
      prevHist = macd(closesMinusOne).histogram;
    }

    let macdScore: number;
    if (hist > 0 && hist > prevHist) macdScore = 0.20;
    else if (hist > 0) macdScore = 0.08;
    else if (hist < 0 && hist < prevHist) macdScore = -0.20;
    else if (hist < 0) macdScore = -0.08;
    else macdScore = 0.0;

    // ── Volume multiplier (0.6 - 1.4) ──
    const volMult = Math.min(1.4, Math.max(0.6, 0.4 + volRatio * 0.5));

    // ── BB bonus (max 0.15) ──
    let bbScore = 0;
    if (bb.squeeze) {
      bbScore += 0.05;
    }
    if (bb.pctB < 0.1) {
      bbScore += 0.10; // Near lower band — bullish
    } else if (bb.pctB > 0.9) {
      bbScore -= 0.10; // Near upper band — bearish
    } else if (bb.pctB < 0.3) {
      bbScore += 0.05;
    } else if (bb.pctB > 0.7) {
      bbScore -= 0.05;
    }

    // ── Composite score ──
    let composite = (crossScore + rsiScore + macdScore + bbScore) * volMult;

    // ── Regime adjustments ──
    if (regime === MarketRegime.RANGING) {
      // Dampen unless extreme RSI + BB
      const extremeCondition = (r < 30 || r > 70) && (bb.pctB < 0.1 || bb.pctB > 0.9);
      if (!extremeCondition) {
        composite *= 0.5;
      }
    } else if (regime === MarketRegime.TRENDING) {
      if (strongUptrend && composite > 0) {
        composite *= 1.2;
      }
    }

    // ── HTF filter ──
    if (htf === 'bearish' && composite > 0) {
      composite *= 0.5; // Opposing HTF reduces by 50%
    } else if (htf === 'bullish' && composite > 0) {
      composite *= 1.1; // Aligned boosts 10%
    } else if (htf === 'bullish' && composite < 0) {
      composite *= 0.5; // Opposing sell signal reduced
    } else if (htf === 'bearish' && composite < 0) {
      composite *= 1.1; // Aligned sell boosted
    }

    // ── Block buys in downtrend (unless ranging) ──
    if (!uptrend && composite > 0 && regime !== MarketRegime.RANGING) {
      return hold('downtrend — buy blocked', currentAtr, regime, htf);
    }

    // ── Determine action ──
    let action: SignalAction;
    let reason: string;

    if (composite >= config.buyScore) {
      action = SignalAction.BUY;
      reason = `BUY score=${composite.toFixed(3)} cross=${crossScore.toFixed(2)} rsi=${r.toFixed(1)} macd=${hist.toFixed(4)} regime=${regime} htf=${htf}`;
    } else if (composite <= -config.sellScore) {
      action = SignalAction.SELL;
      reason = `SELL score=${composite.toFixed(3)} cross=${crossScore.toFixed(2)} rsi=${r.toFixed(1)} macd=${hist.toFixed(4)} regime=${regime} htf=${htf}`;
    } else {
      action = SignalAction.HOLD;
      reason = `HOLD score=${composite.toFixed(3)} cross=${crossScore.toFixed(2)} rsi=${r.toFixed(1)} regime=${regime} htf=${htf}`;
    }

    return {
      action,
      score: composite,
      reason,
      atr: currentAtr,
      regime,
      htfTrend: htf,
      metadata: {
        crossScore,
        rsiScore,
        rsiValue: r,
        macdScore,
        macdHistogram: hist,
        bbScore,
        bbPctB: bb.pctB,
        bbSqueeze: bb.squeeze,
        volRatio,
        volMult,
        adxValue: adxVal,
        divergence,
        uptrend,
        strongUptrend,
      },
    };
  }
}
