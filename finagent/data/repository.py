from __future__ import annotations

import json
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pandas as pd

from finagent.db import Database
from finagent.protocol.signal import SignalObject


class Repository:
    def __init__(self, db: Database):
        self.db = db

    def latest_trade_date(self) -> str:
        value = self.db.scalar("SELECT MAX(trade_date) FROM sys_daily_price_qfq")
        if not value:
            raise RuntimeError(
                "price database is empty; run bootstrap-demo or load pyfinopen materialized data"
            )
        return str(value)

    def price_history(self, symbol: str, at: str | date, limit: int = 320) -> pd.DataFrame:
        as_of = at.isoformat() if isinstance(at, date) else at
        rows = self.db.query(
            """SELECT * FROM sys_daily_price_qfq WHERE symbol=? AND trade_date<=?
            ORDER BY trade_date DESC LIMIT ?""",
            (symbol, as_of, limit),
        )
        frame = pd.DataFrame(reversed(rows))
        if not frame.empty:
            frame["trade_date"] = pd.to_datetime(frame.trade_date)
            frame = frame.set_index("trade_date")
        return frame

    def market_history(self, at: str | date, sessions: int = 320) -> pd.DataFrame:
        as_of = at.isoformat() if isinstance(at, date) else at
        cutoff = self.db.scalar(
            """SELECT MIN(trade_date) FROM (
            SELECT DISTINCT trade_date FROM sys_daily_price_qfq WHERE trade_date<=?
            ORDER BY trade_date DESC LIMIT ?) recent""",
            (as_of, sessions),
        )
        rows = self.db.query(
            "SELECT * FROM sys_daily_price_qfq WHERE trade_date>=? AND trade_date<=? ORDER BY symbol,trade_date",
            (cutoff, as_of),
        )
        frame = pd.DataFrame(rows)
        if not frame.empty:
            frame["trade_date"] = pd.to_datetime(frame.trade_date)
        return frame

    def replace_snapshot(self, trade_date: str, layer: str, records: list[dict[str, Any]]) -> None:
        self.db.execute(
            "DELETE FROM agent_funnel_snapshot WHERE trade_date=? AND layer=?", (trade_date, layer)
        )
        self.db.executemany(
            "INSERT INTO agent_funnel_snapshot(trade_date,layer,symbol,meta) VALUES (?,?,?,?)",
            [
                (
                    trade_date,
                    layer,
                    item["symbol"],
                    json.dumps(item, ensure_ascii=False, default=str),
                )
                for item in records
            ],
        )

    def store_signals(self, signals: list[SignalObject]) -> None:
        if not signals:
            return
        for signal in signals:
            self.db.execute(
                "DELETE FROM agent_signal_value WHERE signal_id=? AND trade_date=? AND symbol=?",
                (signal.signal_id, signal.trade_date.isoformat(), signal.symbol),
            )
        self.db.executemany(
            """INSERT INTO agent_signal_value
            (signal_id,trade_date,symbol,score,raw_value,evidence_hash,payload) VALUES (?,?,?,?,?,?,?)""",
            [signal.to_db_row() for signal in signals],
        )

    def store_decisions(self, decisions: list[dict[str, Any]]) -> None:
        for item in decisions:
            self.db.execute(
                "DELETE FROM agent_decision_archive WHERE decision_id=?", (item["decision_id"],)
            )
        self.db.executemany(
            """INSERT INTO agent_decision_archive
            (decision_id,trace_id,trade_date,symbol,rating,final_score,verdict_reason,key_risk,
             bull_case,bear_case,signal_contrib,post_return_20d) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
            [
                (
                    item["decision_id"],
                    item["trace_id"],
                    item["trade_date"],
                    item["symbol"],
                    item["rating"],
                    item["final_score"],
                    item["verdict_reason"],
                    item["key_risk"],
                    json.dumps(item["bull_case"], ensure_ascii=False),
                    json.dumps(item["bear_case"], ensure_ascii=False),
                    json.dumps(item["signal_contrib"], ensure_ascii=False),
                    None,
                )
                for item in decisions
            ],
        )

    def store_report(self, report: dict[str, Any]) -> None:
        self.db.execute(
            "DELETE FROM agent_daily_report WHERE trade_date=?", (report["trade_date"],)
        )
        self.db.execute(
            """INSERT INTO agent_daily_report
            (report_id,trace_id,trade_date,content_md,stats,status,created_at,confirmed_by,confirmed_at)
            VALUES (?,?,?,?,?,?,?,?,?)""",
            (
                report["report_id"],
                report["trace_id"],
                report["trade_date"],
                report["content_md"],
                json.dumps(report["stats"], ensure_ascii=False),
                report.get("status", "pending_review"),
                report["created_at"],
                report.get("confirmed_by"),
                report.get("confirmed_at"),
            ),
        )

    def latest_report(self) -> dict[str, Any] | None:
        return self.db.one("SELECT * FROM agent_daily_report ORDER BY trade_date DESC LIMIT 1")

    def review_report(self, report_id: str, operator: str, action: str) -> dict[str, Any]:
        reviewer = operator.strip()
        if not reviewer:
            raise ValueError("report review requires a named operator")
        if action not in {"publish", "reject"}:
            raise ValueError(f"unsupported report review action: {action}")
        report = self.db.one("SELECT * FROM agent_daily_report WHERE report_id=?", (report_id,))
        if not report:
            raise KeyError(f"report not found: {report_id}")
        current = str(report["status"])
        target = "published" if action == "publish" else "auto_observation"
        if current == target:
            return report
        if current != "pending_review":
            raise RuntimeError(f"report in {current} cannot transition to {target}")
        reviewed_at = datetime.now(UTC).isoformat()
        self.db.execute(
            """UPDATE agent_daily_report SET status=?,confirmed_by=?,confirmed_at=?
            WHERE report_id=? AND status='pending_review'""",
            (target, reviewer, reviewed_at, report_id),
        )
        return self.db.one("SELECT * FROM agent_daily_report WHERE report_id=?", (report_id,)) or {}

    def auto_downgrade_pending_reports(
        self, timeout_minutes: int = 30, now: datetime | None = None
    ) -> list[dict[str, Any]]:
        """Publish overdue reports as non-tradable observation editions, idempotently."""
        if timeout_minutes <= 0:
            raise ValueError("report timeout must be positive")
        checked_at = now or datetime.now(UTC)
        if checked_at.tzinfo is None:
            checked_at = checked_at.replace(tzinfo=UTC)
        cutoff = checked_at - timedelta(minutes=timeout_minutes)
        downgraded: list[dict[str, Any]] = []
        for report in self.db.query(
            "SELECT * FROM agent_daily_report WHERE status='pending_review' ORDER BY created_at"
        ):
            created_at = report["created_at"]
            if isinstance(created_at, datetime):
                created = created_at
            else:
                created = datetime.fromisoformat(str(created_at).replace("Z", "+00:00"))
            if created.tzinfo is None:
                created = created.replace(tzinfo=UTC)
            if created > cutoff:
                continue
            stats = (
                json.loads(report["stats"]) if isinstance(report["stats"], str) else report["stats"]
            )
            stats = {
                **stats,
                "human_confirmed": False,
                "auto_downgraded_at": checked_at.isoformat(),
                "auto_downgrade_reason": f"pending_review>{timeout_minutes}m",
            }
            marker = "> ⚠ 本报告超过人工确认时限，已自动降级为观察版；未经人工确认，不得触发模拟或真实交易。"
            content = str(report["content_md"])
            if marker not in content:
                content = content.rstrip() + "\n\n" + marker + "\n"
            changed = self.db.execute(
                """UPDATE agent_daily_report
                SET status='auto_observation',confirmed_by='system_timeout',confirmed_at=?,
                    content_md=?,stats=?
                WHERE report_id=? AND status='pending_review'""",
                (
                    checked_at.isoformat(),
                    content,
                    json.dumps(stats, ensure_ascii=False),
                    report["report_id"],
                ),
            )
            if changed:
                updated = self.db.one(
                    "SELECT * FROM agent_daily_report WHERE report_id=?", (report["report_id"],)
                )
                if updated:
                    downgraded.append(updated)
        return downgraded
