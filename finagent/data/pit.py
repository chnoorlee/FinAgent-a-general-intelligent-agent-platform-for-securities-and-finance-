from __future__ import annotations

import json
from datetime import date, timedelta
from typing import Any

from finagent.db import Database


def estimated_visible_date(report_date: date) -> date:
    return report_date + timedelta(days=90)


def build_pit_rows(
    source_rows: list[dict[str, Any]], payload_columns: list[str]
) -> list[tuple[str, str, str, int, str, str]]:
    unique: dict[tuple[str, str], tuple[str, str, str, int, str, str]] = {}
    for row in source_rows:
        symbol = str(row["symbol"])
        report_day = date.fromisoformat(str(row["report_date"])[:10])
        payload = {column: row.get(column) for column in payload_columns}
        item = (
            symbol,
            report_day.isoformat(),
            estimated_visible_date(report_day).isoformat(),
            1,
            "estimated_90d",
            json.dumps(payload, ensure_ascii=False, default=str),
        )
        unique[(symbol, report_day.isoformat())] = item
    return list(unique.values())


def write_pit_rows(db: Database, rows: list[tuple[str, str, str, int, str, str]]) -> int:
    for symbol, report_date, *_ in rows:
        db.execute(
            "DELETE FROM sys_pit_financial WHERE symbol=? AND report_date=?",
            (symbol, report_date),
        )
    return db.executemany(
        """INSERT INTO sys_pit_financial
        (symbol,report_date,visible_date,is_estimated,source,payload) VALUES (?,?,?,?,?,?)""",
        rows,
    )


def update_real_announce_date(
    db: Database, symbol: str, report_date: str, announce_date: str, source: str
) -> None:
    changed = db.execute(
        """UPDATE sys_pit_financial SET visible_date=?,is_estimated=0,source=?
        WHERE symbol=? AND report_date=?""",
        (announce_date, source, symbol, report_date),
    )
    if changed != 1:
        raise KeyError(f"PIT row not found: {symbol}/{report_date}")
