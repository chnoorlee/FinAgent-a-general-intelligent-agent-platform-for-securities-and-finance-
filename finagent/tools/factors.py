from __future__ import annotations

import numpy as np
import pandas as pd

from finagent.db import Database
from finagent.tools.fundamental import get_fundamental_pit

PRICE_FACTORS = [
    "mom_5d",
    "mom_20d",
    "mom_60d",
    "vol_20d",
    "turnover_20d",
    "amt_20d",
    "dist_52w_high",
]
FUNDAMENTAL_FACTORS = [
    "roe_ttm",
    "gross_margin",
    "net_margin",
    "rev_yoy",
    "profit_yoy",
    "debt_ratio",
    "ocf_to_profit",
]


def compute_price_factors(history: pd.DataFrame) -> pd.DataFrame:
    records: list[dict[str, object]] = []
    for symbol, group in history.groupby("symbol", sort=False):
        group = group.sort_values("trade_date")
        if len(group) < 252:
            continue
        close = pd.to_numeric(group.close)
        returns = close.pct_change()
        volume = pd.to_numeric(group.volume, errors="coerce")
        if "float_shares" in group:
            float_shares = pd.to_numeric(group.float_shares, errors="coerce").replace(0, np.nan)
            turnover_20d = (volume / float_shares).tail(20).mean()
        else:
            # Source data has no reliable free-float history. This volume activity ratio is an
            # explicit proxy and must not be described as exchange-reported turnover rate.
            baseline = volume.rolling(60, min_periods=60).mean().replace(0, np.nan)
            turnover_20d = (volume / baseline).tail(20).mean()
        records.append(
            {
                "symbol": symbol,
                "trade_date": pd.to_datetime(group.trade_date.iloc[-1]).date().isoformat(),
                "mom_5d": close.iloc[-1] / close.iloc[-6] - 1,
                "mom_20d": close.iloc[-1] / close.iloc[-21] - 1,
                "mom_60d": close.iloc[-1] / close.iloc[-61] - 1,
                "vol_20d": returns.tail(20).std(ddof=0),
                "turnover_20d": turnover_20d,
                "amt_20d": pd.to_numeric(group.amount).tail(20).mean(),
                "dist_52w_high": close.iloc[-1] / close.tail(252).max() - 1,
            }
        )
    return pd.DataFrame(records)


def compute_fundamental_factors(db: Database, symbols: list[str], trade_date: str) -> pd.DataFrame:
    """Compute only point-in-time-visible fundamental factors for a cross-section."""
    records: list[dict[str, object]] = []
    for symbol in symbols:
        rows = get_fundamental_pit(db, symbol, trade_date, 8)
        if not rows:
            continue
        latest = rows[0]
        ttm = rows[:4]

        def total(field: str, visible_rows: list[dict[str, object]] = ttm) -> float:
            return float(sum(float(row.get(field) or 0) for row in visible_rows))

        revenue_ttm = total("revenue")
        profit_ttm = total("net_profit")
        equity = float(latest.get("equity") or 0)
        assets = float(latest.get("total_assets") or 0)
        prior = rows[4] if len(rows) >= 5 else {}
        prior_revenue = float(prior.get("revenue") or 0)
        prior_profit = float(prior.get("net_profit") or 0)
        records.append(
            {
                "symbol": symbol,
                "trade_date": trade_date,
                "roe_ttm": profit_ttm / equity if equity else np.nan,
                "gross_margin": total("gross_profit") / revenue_ttm if revenue_ttm else np.nan,
                "net_margin": profit_ttm / revenue_ttm if revenue_ttm else np.nan,
                "rev_yoy": float(latest.get("revenue") or 0) / prior_revenue - 1
                if prior_revenue
                else np.nan,
                "profit_yoy": float(latest.get("net_profit") or 0) / prior_profit - 1
                if prior_profit
                else np.nan,
                "debt_ratio": float(latest.get("total_liabilities") or 0) / assets
                if assets
                else np.nan,
                "ocf_to_profit": total("ocf") / profit_ttm if profit_ttm else np.nan,
            }
        )
    return pd.DataFrame(records)


def winsorized_zscores(frame: pd.DataFrame, columns: list[str] | None = None) -> pd.DataFrame:
    result = frame.copy()
    for column in columns or [*PRICE_FACTORS, *FUNDAMENTAL_FACTORS]:
        if column not in result:
            continue
        values = pd.to_numeric(result[column], errors="coerce")
        lower, upper = values.quantile([0.01, 0.99])
        clipped = values.clip(lower, upper)
        std = clipped.std(ddof=0)
        result[column + "_z"] = (clipped - clipped.mean()) / std if std else 0.0
    return result.replace([np.inf, -np.inf], np.nan)


def factor_rows(frame: pd.DataFrame) -> list[tuple[str, str, str, float]]:
    columns = [column for column in frame.columns if column not in {"symbol", "trade_date"}]
    rows: list[tuple[str, str, str, float]] = []
    for item in frame.to_dict("records"):
        for column in columns:
            value = item[column]
            if pd.notna(value):
                rows.append((str(item["symbol"]), str(item["trade_date"]), column, float(value)))
    return rows
