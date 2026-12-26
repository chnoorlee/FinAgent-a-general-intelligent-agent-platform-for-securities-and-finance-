from __future__ import annotations

from dataclasses import asdict, dataclass
from decimal import Decimal

import numpy as np
import pandas as pd


@dataclass
class Performance:
    total_return: float
    annual_return: float
    annual_volatility: float
    sharpe: float
    max_drawdown: float
    win_rate: float
    annual_turnover: float
    days: int


@dataclass
class BacktestResult:
    full: Performance
    in_sample: Performance
    out_of_sample: Performance
    benchmark_total_return: float
    oos_passes_gate: bool
    ledger: list[dict[str, object]]

    def to_dict(self) -> dict[str, object]:
        return {
            "full": asdict(self.full),
            "in_sample": asdict(self.in_sample),
            "out_of_sample": asdict(self.out_of_sample),
            "benchmark_total_return": self.benchmark_total_return,
            "oos_passes_gate": self.oos_passes_gate,
            "ledger": self.ledger,
        }


def _performance(returns: pd.Series, turnover: pd.Series) -> Performance:
    clean = returns.fillna(0.0)
    if clean.empty:
        return Performance(0, 0, 0, 0, 0, 0, 0, 0)
    curve = (1 + clean).cumprod()
    total = float(curve.iloc[-1] - 1)
    years = max(len(clean) / 252, 1 / 252)
    annual = float((1 + total) ** (1 / years) - 1) if total > -1 else -1.0
    volatility = float(clean.std(ddof=0) * np.sqrt(252))
    sharpe = float(clean.mean() / clean.std(ddof=0) * np.sqrt(252)) if clean.std(ddof=0) else 0.0
    # Each window starts with unit wealth, even when the first day is a loss.
    drawdown = curve / curve.cummax().clip(lower=1.0) - 1
    return Performance(
        total_return=total,
        annual_return=annual,
        annual_volatility=volatility,
        sharpe=sharpe,
        max_drawdown=float(-drawdown.min()),
        win_rate=float((clean > 0).mean()),
        annual_turnover=float(turnover.sum() / years),
        days=len(clean),
    )


class CrossSectionalBacktester:
    """Weekly momentum example with next-session activation and explicit costs."""

    def __init__(
        self,
        top_n: int = 20,
        lookback: int = 60,
        transaction_cost_bps: float = 15,
        slippage_bps: float = 10,
        train_ratio: float = 0.70,
    ):
        self.top_n = top_n
        self.lookback = lookback
        self.cost_rate = (transaction_cost_bps + slippage_bps) / 10_000
        self.train_ratio = train_ratio

    def run(self, market: pd.DataFrame) -> BacktestResult:
        return self.run_with_curves(market)[0]

    def run_with_curves(self, market: pd.DataFrame) -> tuple[BacktestResult, pd.DataFrame]:
        """Return the same cost-adjusted results plus aligned daily wealth indices."""
        close = market.pivot(index="trade_date", columns="symbol", values="close").sort_index()
        close = close.astype(float)
        asset_returns = close.pct_change().replace([np.inf, -np.inf], np.nan).fillna(0)
        dates = close.index
        current: dict[str, float] = {}
        pending: tuple[pd.Timestamp, dict[str, float]] | None = None
        portfolio_returns: list[float] = []
        turnovers: list[float] = []
        ledger: list[dict[str, object]] = []
        for index, trade_day in enumerate(dates):
            day_return = sum(
                current.get(symbol, 0.0) * asset_returns.at[trade_day, symbol]
                for symbol in close.columns
            )
            turnover = 0.0
            if pending is not None:
                signal_day, target = pending
                turnover = sum(
                    abs(target.get(s, 0) - current.get(s, 0)) for s in set(target) | set(current)
                )
                day_return -= turnover * self.cost_rate
                current = target
                ledger.append(
                    {
                        "signal_date": signal_day.date().isoformat(),
                        "effective_date": trade_day.date().isoformat(),
                        "turnover": round(turnover, 8),
                        "symbols": sorted(target),
                    }
                )
                pending = None
            portfolio_returns.append(day_return)
            turnovers.append(turnover)
            if index >= self.lookback and trade_day.weekday() == 0:
                momentum = close.iloc[index] / close.iloc[index - self.lookback] - 1
                selected = (
                    momentum.dropna().sort_values(ascending=False).head(self.top_n).index.tolist()
                )
                weight = 1 / len(selected) if selected else 0
                pending = (trade_day, {symbol: weight for symbol in selected})
        returns = pd.Series(portfolio_returns, index=dates, name="strategy")
        turnover_series = pd.Series(turnovers, index=dates)
        # Avoid flooring an exact 252-session split to 251 due to binary float rounding.
        split = max(1, int(len(returns) * Decimal(str(self.train_ratio))))
        full = _performance(returns, turnover_series)
        ins = _performance(returns.iloc[:split], turnover_series.iloc[:split])
        oos = _performance(returns.iloc[split:], turnover_series.iloc[split:])
        benchmark = asset_returns.mean(axis=1)
        benchmark_total = float((1 + benchmark).prod() - 1)
        gate = (
            oos.days >= 120
            and oos.sharpe >= 0.8
            and oos.max_drawdown <= 0.20
            and oos.total_return > 0
        )
        result = BacktestResult(full, ins, oos, benchmark_total, gate, ledger)
        daily = pd.DataFrame({"strategy": returns, "benchmark": benchmark})
        return result, (1 + daily).cumprod()


def momentum_information_coefficient(
    market: pd.DataFrame, lookback: int = 60, horizon: int = 20, train_ratio: float = 0.70
) -> dict[str, float | int]:
    close = (
        market.pivot(index="trade_date", columns="symbol", values="close")
        .sort_index()
        .astype(float)
    )
    signal = close / close.shift(lookback) - 1
    forward = close.shift(-horizon) / close - 1
    correlations = signal.corrwith(forward, axis=1).dropna()
    split = int(len(correlations) * Decimal(str(train_ratio)))
    oos = correlations.iloc[split:]
    mean = float(oos.mean()) if len(oos) else 0.0
    std = float(oos.std(ddof=0)) if len(oos) else 0.0
    return {
        "oos_ic": mean,
        "oos_ir": mean / std if std else 0.0,
        "observations": len(oos),
    }
