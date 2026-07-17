from __future__ import annotations

import json
from datetime import date
from typing import Any

from finagent.db import Database


def get_fundamental_pit(
    db: Database, symbol: str, at: date | str, n_quarters: int = 8
) -> list[dict[str, Any]]:
    as_of = at.isoformat() if isinstance(at, date) else at
    rows = db.query(
        """SELECT symbol,report_date,visible_date,is_estimated,source,payload
        FROM sys_pit_financial WHERE symbol=? AND visible_date<=?
        ORDER BY report_date DESC LIMIT ?""",
        (symbol, as_of, n_quarters),
    )
    for row in rows:
        payload = row.pop("payload")
        row.update(json.loads(payload) if isinstance(payload, str) else payload)
    return rows


def growth_quality_metrics(rows: list[dict[str, Any]]) -> dict[str, float | None]:
    if not rows:
        return {"roe": None, "debt_ratio": None, "ocf_to_profit": None, "rev_growth": None}
    latest = rows[0]
    equity = float(latest.get("equity") or 0)
    assets = float(latest.get("total_assets") or 0)
    profit = float(latest.get("net_profit") or 0)
    older_revenue = float(rows[min(4, len(rows) - 1)].get("revenue") or 0)
    revenue = float(latest.get("revenue") or 0)
    return {
        "roe": profit / equity if equity else None,
        "debt_ratio": float(latest.get("total_liabilities") or 0) / assets if assets else None,
        "ocf_to_profit": float(latest.get("ocf") or 0) / profit if profit else None,
        "rev_growth": revenue / older_revenue - 1 if older_revenue else None,
    }
