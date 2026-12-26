from __future__ import annotations

import numpy as np
import pandas as pd


def risk_statistics(close: pd.Series, benchmark_returns: pd.Series) -> dict[str, float]:
    returns = pd.to_numeric(close).pct_change().dropna().tail(250)
    benchmark = pd.to_numeric(benchmark_returns).reindex(returns.index).dropna()
    aligned = returns.reindex(benchmark.index)
    variance = float(benchmark.var(ddof=0)) if len(benchmark) else 0.0
    beta = float(np.cov(aligned, benchmark, ddof=0)[0, 1] / variance) if variance else 0.0
    curve = (1 + returns).cumprod()
    peak = curve.cummax().clip(lower=1.0)
    max_drawdown = float((1 - curve / peak).max()) if len(curve) else 0.0
    var_95 = float(-returns.quantile(0.05)) if len(returns) else 0.0
    return {
        "beta_250d": beta,
        "max_drawdown_250d": max_drawdown,
        "var_95": max(var_95, 0.0),
    }
