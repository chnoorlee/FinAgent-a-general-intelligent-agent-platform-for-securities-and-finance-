from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

from finagent.db import Database


@dataclass
class QFQResult:
    adjusted: pd.DataFrame
    quarantined: pd.DataFrame


def materialize_qfq(prices: pd.DataFrame, factors: pd.DataFrame) -> QFQResult:
    """Apply the latest factor visible on or before each trade date."""
    required_prices = {"symbol", "trade_date", "open", "high", "low", "close"}
    required_factors = {"symbol", "adjust_date", "adj_factor"}
    if missing := required_prices - set(prices.columns):
        raise ValueError(f"missing price columns: {sorted(missing)}")
    if missing := required_factors - set(factors.columns):
        raise ValueError(f"missing factor columns: {sorted(missing)}")
    clean_prices = prices.copy()
    clean_factors = factors.copy()
    clean_prices["trade_date"] = pd.to_datetime(clean_prices["trade_date"])
    clean_factors["adjust_date"] = pd.to_datetime(clean_factors["adjust_date"], errors="coerce")
    clean_factors["adj_factor"] = pd.to_numeric(clean_factors["adj_factor"], errors="coerce")
    clean_factors = clean_factors[
        (clean_factors.adjust_date > pd.Timestamp("1900-01-01"))
        & clean_factors.adj_factor.notna()
        & (clean_factors.adj_factor > 0)
    ]
    outputs: list[pd.DataFrame] = []
    for symbol, symbol_prices in clean_prices.groupby("symbol", sort=False):
        symbol_factors = clean_factors[clean_factors.symbol == symbol]
        if symbol_factors.empty:
            merged = symbol_prices.copy()
            merged["adj_factor"] = np.nan
        else:
            merged = pd.merge_asof(
                symbol_prices.sort_values("trade_date"),
                symbol_factors.sort_values("adjust_date")[["adjust_date", "adj_factor"]],
                left_on="trade_date",
                right_on="adjust_date",
                direction="backward",
            )
        outputs.append(merged)
    merged = pd.concat(outputs, ignore_index=True) if outputs else clean_prices.iloc[:0].copy()
    invalid = merged.adj_factor.isna() | (merged.adj_factor <= 0)
    quarantined = merged[invalid].copy()
    adjusted = merged[~invalid].copy()
    for column in ["open", "high", "low", "close"]:
        adjusted[column] = pd.to_numeric(adjusted[column]) * adjusted.adj_factor
    return QFQResult(adjusted, quarantined)


def continuity_error(adjusted: pd.DataFrame, reference: pd.DataFrame) -> pd.DataFrame:
    left = adjusted.copy()
    right = reference.copy()
    left["trade_date"] = pd.to_datetime(left.trade_date)
    right["trade_date"] = pd.to_datetime(right.trade_date)
    left["return_actual"] = left.groupby("symbol").close.pct_change()
    right["return_reference"] = right.groupby("symbol").close.pct_change()
    merged = left.merge(
        right[["symbol", "trade_date", "return_reference"]], on=["symbol", "trade_date"]
    )
    merged["absolute_error"] = (merged.return_actual - merged.return_reference).abs()
    return merged


def _identifier(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_]+", value):
        raise ValueError(f"unsafe identifier: {value}")
    return value


def _metadata_map(
    db: Database,
    *,
    table: str | None,
    symbol_column: str,
    value_column: str,
) -> dict[str, str]:
    if not table:
        return {}
    table = _identifier(table)
    symbol_column = _identifier(symbol_column)
    value_column = _identifier(value_column)
    rows = db.query(
        f"SELECT {symbol_column} AS symbol,{value_column} AS value FROM {table} "
        f"WHERE {symbol_column} IS NOT NULL AND {value_column} IS NOT NULL"
    )
    return {
        str(row["symbol"]): str(row["value"]).strip() for row in rows if str(row["value"]).strip()
    }


def build_qfq_database(
    db: Database,
    *,
    price_table: str,
    factor_table: str,
    name_table: str | None = None,
    name_symbol_column: str = "symbol",
    name_column: str = "name",
    industry_table: str | None = None,
    industry_symbol_column: str = "symbol",
    industry_column: str = "industry",
    min_metadata_coverage: float = 0.99,
    sessions: int | None = None,
    batch_size: int = 100,
    write: bool = False,
) -> dict[str, Any]:
    price_table = _identifier(price_table)
    factor_table = _identifier(factor_table)
    symbols = [
        str(next(iter(row.values())))
        for row in db.query(f"SELECT DISTINCT symbol FROM {price_table} ORDER BY symbol")
    ]
    names = _metadata_map(
        db,
        table=name_table,
        symbol_column=name_symbol_column,
        value_column=name_column,
    )
    industries = _metadata_map(
        db,
        table=industry_table,
        symbol_column=industry_symbol_column,
        value_column=industry_column,
    )
    name_coverage = sum(symbol in names for symbol in symbols) / max(len(symbols), 1)
    industry_coverage = sum(symbol in industries for symbol in symbols) / max(len(symbols), 1)
    if write and (
        name_coverage < min_metadata_coverage or industry_coverage < min_metadata_coverage
    ):
        raise RuntimeError(
            "refusing QFQ write: security name/industry coverage is below "
            f"{min_metadata_coverage:.1%} (name={name_coverage:.1%}, "
            f"industry={industry_coverage:.1%}); pass verified metadata table mappings"
        )
    cutoff = None
    if sessions:
        cutoff = db.scalar(
            f"""SELECT MIN(trade_date) FROM (
            SELECT DISTINCT trade_date FROM {price_table} ORDER BY trade_date DESC LIMIT ?) recent""",
            (sessions,),
        )
    adjusted_rows = quarantined_rows = 0
    for start in range(0, len(symbols), batch_size):
        batch = symbols[start : start + batch_size]
        placeholders = ",".join("?" for _ in batch)
        date_clause = " AND trade_date>=?" if cutoff else ""
        price_params: list[Any] = list(batch)
        if cutoff:
            price_params.append(cutoff)
        prices = pd.DataFrame(
            db.query(
                f"""SELECT symbol,trade_date,open,high,low,close,volume,amount
                FROM {price_table} WHERE symbol IN ({placeholders}){date_clause}
                ORDER BY symbol,trade_date""",
                price_params,
            )
        )
        factors = pd.DataFrame(
            db.query(
                f"""SELECT symbol,adjust_date,adj_factor FROM {factor_table}
                WHERE symbol IN ({placeholders}) ORDER BY symbol,adjust_date""",
                batch,
            )
        )
        if prices.empty:
            continue
        result = materialize_qfq(prices, factors)
        adjusted_rows += len(result.adjusted)
        quarantined_rows += len(result.quarantined)
        if not write:
            continue
        delete_params: list[Any] = list(batch)
        delete_date = " AND trade_date>=?" if cutoff else ""
        if cutoff:
            delete_params.append(cutoff)
        db.execute(
            f"DELETE FROM sys_daily_price_qfq WHERE symbol IN ({placeholders}){delete_date}",
            delete_params,
        )
        rows = [
            (
                item.symbol,
                pd.Timestamp(item.trade_date).date().isoformat(),
                names.get(str(item.symbol)),
                industries.get(str(item.symbol)),
                item.open,
                item.high,
                item.low,
                item.close,
                item.volume,
                item.amount,
                item.adj_factor,
            )
            for item in result.adjusted.itertuples()
        ]
        db.executemany(
            """INSERT INTO sys_daily_price_qfq
            (symbol,trade_date,name,industry,open,high,low,close,volume,amount,adj_factor)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            rows,
        )
    return {
        "symbols": len(symbols),
        "adjusted_rows": adjusted_rows,
        "quarantined_rows": quarantined_rows,
        "name_coverage": name_coverage,
        "industry_coverage": industry_coverage,
        "sessions": sessions,
        "written": write,
    }
