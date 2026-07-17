from __future__ import annotations

import numpy as np
import pandas as pd


def ema(series: pd.Series, span: int) -> pd.Series:
    return series.ewm(span=span, adjust=False, min_periods=span).mean()


def rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / period, adjust=False, min_periods=period).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / period, adjust=False, min_periods=period).mean()
    rs = gain / loss.replace(0, np.nan)
    return 100 - (100 / (1 + rs))


def technical_indicators(frame: pd.DataFrame) -> pd.DataFrame:
    required = {"high", "low", "close", "volume"}
    missing = required - set(frame.columns)
    if missing:
        raise ValueError(f"missing price columns: {sorted(missing)}")
    out = frame.copy().sort_index()
    out["ma_5"] = out.close.rolling(5).mean()
    out["ma_20"] = out.close.rolling(20).mean()
    out["ma_60"] = out.close.rolling(60).mean()
    out["ema_12"] = ema(out.close, 12)
    out["ema_26"] = ema(out.close, 26)
    out["macd"] = out.ema_12 - out.ema_26
    out["macd_signal"] = ema(out.macd, 9)
    out["macd_hist"] = out.macd - out.macd_signal
    out["rsi_14"] = rsi(out.close, 14)
    low_9 = out.low.rolling(9).min()
    high_9 = out.high.rolling(9).max()
    rsv = 100 * (out.close - low_9) / (high_9 - low_9).replace(0, np.nan)
    out["kdj_k"] = rsv.ewm(alpha=1 / 3, adjust=False).mean()
    out["kdj_d"] = out.kdj_k.ewm(alpha=1 / 3, adjust=False).mean()
    out["kdj_j"] = 3 * out.kdj_k - 2 * out.kdj_d
    std20 = out.close.rolling(20).std(ddof=0)
    out["boll_mid"] = out.ma_20
    out["boll_upper"] = out.ma_20 + 2 * std20
    out["boll_lower"] = out.ma_20 - 2 * std20
    out["volume_ma_5"] = out.volume.rolling(5).mean()
    out["volume_ma_20"] = out.volume.rolling(20).mean()
    signed = np.sign(out.close.diff()).fillna(0)
    out["obv"] = (signed * out.volume).cumsum()
    return out


def technical_score(frame: pd.DataFrame) -> tuple[float, dict[str, float | str]]:
    ind = technical_indicators(frame)
    if len(ind) < 60:
        return 0.0, {"reason": "insufficient_history"}
    last, prev = ind.iloc[-1], ind.iloc[-2]
    score = 0.0
    triggers: list[str] = []
    if prev.macd <= prev.macd_signal and last.macd > last.macd_signal:
        score += 0.30
        triggers.append("macd_golden_cross")
    if prev.rsi_14 < 30 <= last.rsi_14:
        score += 0.25
        triggers.append("rsi_rebound")
    prior_high = float(ind.close.iloc[-21:-1].max())
    if last.close > prior_high and last.volume > 1.5 * last.volume_ma_20:
        score += 0.35
        triggers.append("volume_breakout_20d")
    if last.close > last.boll_upper:
        score += 0.10
        triggers.append("bollinger_breakout")
    patterns = price_patterns(ind)
    if patterns["hammer"] or patterns["bullish_engulfing"]:
        score += 0.10
        triggers.append("bullish_candlestick")
    if patterns["double_bottom"]:
        score += 0.15
        triggers.append("double_bottom")
    if patterns["flag"]:
        score += 0.10
        triggers.append("flag")
    evidence: dict[str, float | str] = {
        "macd": round(float(last.macd), 6),
        "macd_signal": round(float(last.macd_signal), 6),
        "rsi_14": round(float(last.rsi_14), 4),
        "triggers": ",".join(triggers) or "none",
    }
    return min(score, 1.0), evidence


def price_patterns(frame: pd.DataFrame) -> dict[str, bool]:
    if len(frame) < 40:
        return {
            "hammer": False,
            "doji": False,
            "bullish_engulfing": False,
            "double_bottom": False,
            "breakout_20d": False,
            "flag": False,
        }
    last, previous = frame.iloc[-1], frame.iloc[-2]
    body = abs(float(last.close - last.open))
    full_range = max(float(last.high - last.low), 1e-12)
    lower_shadow = float(min(last.open, last.close) - last.low)
    hammer = lower_shadow >= 2 * max(body, 1e-12) and body / full_range <= 0.35
    doji = body / full_range <= 0.10
    bullish_engulfing = (
        previous.close < previous.open
        and last.close > last.open
        and last.open <= previous.close
        and last.close >= previous.open
    )
    close = pd.to_numeric(frame.close)
    window = close.tail(40).to_numpy()
    local_minima = [
        index
        for index in range(1, len(window) - 1)
        if window[index] < window[index - 1] and window[index] <= window[index + 1]
    ]
    double_bottom = False
    for first, second in zip(local_minima, local_minima[1:], strict=False):
        if second - first < 5:
            continue
        similar = abs(window[first] / window[second] - 1) < 0.03
        rebound = window[first : second + 1].max() / min(window[first], window[second]) - 1 > 0.08
        double_bottom = double_bottom or (similar and rebound)
    breakout = float(last.close) > float(close.iloc[-21:-1].max())
    impulse = close.iloc[-20:-10].max() / close.iloc[-20] - 1 > 0.08
    consolidation = close.tail(10).max() / close.tail(10).min() - 1 < 0.06
    volume_contracts = float(frame.volume.tail(5).mean()) < float(frame.volume.iloc[-20:-10].mean())
    flag = bool(impulse and consolidation and volume_contracts)
    return {
        "hammer": bool(hammer),
        "doji": bool(doji),
        "bullish_engulfing": bool(bullish_engulfing),
        "double_bottom": bool(double_bottom),
        "breakout_20d": bool(breakout),
        "flag": flag,
    }
