from __future__ import annotations

from datetime import date, datetime
from typing import Any

from finagent.capital_gate import evaluate_capital_gate
from finagent.config import Settings
from finagent.db import Database
from finagent.execution.coordinator import verify_live_order_ledger

REQUIRED_LIVE_TABLES = {
    "sys_daily_price_qfq",
    "sys_pit_financial",
    "sys_factor_daily",
    "news_document",
    "agent_signal_registry",
    "agent_signal_value",
    "agent_anomaly_card",
    "agent_hypothesis",
    "agent_backtest_run",
    "agent_funnel_snapshot",
    "agent_decision_archive",
    "agent_daily_report",
    "agent_trace_log",
    "paper_order",
    "paper_account",
    "paper_position",
    "trade_approval",
    "capital_gate_evidence",
    "live_order",
    "live_order_event",
}


def _tables(db: Database) -> set[str]:
    if db.dialect == "sqlite":
        rows = db.query("SELECT name FROM sqlite_master WHERE type='table'")
        return {str(row["name"]) for row in rows}
    rows = db.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE()"
    )
    return {str(row["table_name"]) for row in rows}


def _as_date(value: Any) -> date | None:
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    try:
        return date.fromisoformat(str(value)[:10])
    except (TypeError, ValueError):
        return None


def runtime_readiness(
    settings: Settings, db: Database, *, today: date | None = None
) -> dict[str, Any]:
    checks: dict[str, Any] = dict(settings.readiness())
    reachable = db.ping()
    checks["database_reachable"] = reachable
    if settings.mode == "live" and reachable:
        tables = _tables(db)
        missing = sorted(REQUIRED_LIVE_TABLES - tables)
        checks["missing_tables"] = missing
        checks["schema_complete"] = not missing
        if "sys_daily_price_qfq" in tables:
            stats = (
                db.one(
                    """SELECT COUNT(*) AS rows_count,COUNT(DISTINCT symbol) AS symbols,
                COUNT(DISTINCT trade_date) AS sessions,MAX(trade_date) AS latest,
                SUM(CASE WHEN name IS NULL OR name='' OR industry IS NULL OR industry=''
                    THEN 1 ELSE 0 END) AS missing_metadata
                FROM sys_daily_price_qfq"""
                )
                or {}
            )
            rows_count = int(stats.get("rows_count") or 0)
            latest = _as_date(stats.get("latest"))
            age = ((today or date.today()) - latest).days if latest else 999999
            coverage = 1 - int(stats.get("missing_metadata") or 0) / max(rows_count, 1)
            checks.update(
                {
                    "price_rows_present": rows_count > 0,
                    "universe_sufficient": int(stats.get("symbols") or 0) >= 2_000,
                    "history_sufficient": int(stats.get("sessions") or 0) >= 250,
                    "price_fresh": 0 <= age <= 7,
                    "security_metadata_coverage": round(coverage, 6),
                    "security_metadata_complete": coverage >= 0.99,
                }
            )
        if "sys_pit_financial" in tables:
            checks["pit_data_present"] = (
                int(db.scalar("SELECT COUNT(*) FROM sys_pit_financial") or 0) > 0
            )
        if "news_document" in tables:
            checks["news_data_present"] = (
                int(db.scalar("SELECT COUNT(*) FROM news_document") or 0) > 0
            )

    if reachable:
        tables = _tables(db)
        if {"live_order", "live_order_event"}.issubset(tables):
            live_ledger_ok, live_ledger_errors = verify_live_order_ledger(db)
            checks["live_order_ledger_integrity"] = live_ledger_ok
            checks["live_order_ledger_errors"] = live_ledger_errors
    # Operational readiness is independent from capital evidence, but a corrupt
    # execution ledger is an operational failure.
    operational_ready = all(value for value in checks.values() if isinstance(value, bool))
    capital = evaluate_capital_gate(settings, db)
    capital_ready = (
        settings.mode == "live" and operational_ready and bool(capital["capital_evidence_ready"])
    )
    blockers = list(capital["capital_blockers"])
    if settings.mode != "live":
        blockers.insert(0, "系统未处于 live 模式，资本授权保持关闭")
    if not operational_ready:
        blockers.insert(0, "运行就绪检查未通过，资本授权保持关闭")
    checks.update(
        {
            "operational_ready": operational_ready,
            # Kept as an alias because container health checks already consume `ready`.
            "ready": operational_ready,
            **capital,
            "capital_ready": capital_ready,
            "capital_blockers": blockers,
        }
    )
    return checks
