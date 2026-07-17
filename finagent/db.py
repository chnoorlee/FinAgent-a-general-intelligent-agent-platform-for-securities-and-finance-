from __future__ import annotations

import contextlib
import sqlite3
from collections.abc import Iterable, Iterator, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

SQLITE_SCHEMA = """
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS sys_daily_price_qfq (
  symbol TEXT NOT NULL, trade_date TEXT NOT NULL, name TEXT NOT NULL, industry TEXT NOT NULL,
  open REAL, high REAL, low REAL, close REAL NOT NULL, volume REAL, amount REAL,
  adj_factor REAL, src_updated_at TEXT, PRIMARY KEY(symbol, trade_date)
);
CREATE INDEX IF NOT EXISTS idx_qfq_date ON sys_daily_price_qfq(trade_date);
CREATE TABLE IF NOT EXISTS sys_pit_financial (
  symbol TEXT NOT NULL, report_date TEXT NOT NULL, visible_date TEXT NOT NULL,
  is_estimated INTEGER NOT NULL, source TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(symbol, report_date)
);
CREATE INDEX IF NOT EXISTS idx_pit_visible ON sys_pit_financial(symbol, visible_date);
CREATE TABLE IF NOT EXISTS sys_factor_daily (
  symbol TEXT NOT NULL, trade_date TEXT NOT NULL, factor_name TEXT NOT NULL,
  factor_value REAL, data_hash TEXT, PRIMARY KEY(symbol, trade_date, factor_name)
);
CREATE TABLE IF NOT EXISTS news_document (
  news_id TEXT PRIMARY KEY, symbol TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL,
  publish_time TEXT NOT NULL, source TEXT NOT NULL, raw_title TEXT
);
CREATE INDEX IF NOT EXISTS idx_news_lookup ON news_document(symbol, publish_time);
CREATE TABLE IF NOT EXISTS agent_signal_registry (
  signal_id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_agent TEXT NOT NULL, status TEXT NOT NULL,
  ic REAL, ir REAL, created_at TEXT NOT NULL, promoted_at TEXT, retired_at TEXT, perf_snapshot TEXT
);
CREATE TABLE IF NOT EXISTS agent_signal_value (
  signal_id TEXT NOT NULL, trade_date TEXT NOT NULL, symbol TEXT NOT NULL, score REAL NOT NULL,
  raw_value REAL, evidence_hash TEXT NOT NULL, payload TEXT NOT NULL,
  PRIMARY KEY(signal_id, trade_date, symbol)
);
CREATE TABLE IF NOT EXISTS agent_anomaly_card (
  card_id TEXT PRIMARY KEY, observer TEXT NOT NULL, anomaly_type TEXT NOT NULL, scope TEXT NOT NULL,
  description TEXT NOT NULL, evidence TEXT NOT NULL, novelty_score REAL NOT NULL,
  created_at TEXT NOT NULL, dedup_status TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_hypothesis (
  hyp_id TEXT PRIMARY KEY, card_id TEXT NOT NULL, target TEXT NOT NULL, direction TEXT NOT NULL,
  window_days INTEGER NOT NULL, falsify_condition TEXT NOT NULL, economic_logic TEXT NOT NULL,
  status TEXT NOT NULL, reject_reason TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_backtest_run (
  run_id TEXT PRIMARY KEY, hyp_id TEXT NOT NULL, code_hash TEXT NOT NULL, params TEXT NOT NULL,
  oos_ic REAL, oos_ir REAL, turnover REAL, capacity REAL, robustness TEXT,
  artifact_path TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_funnel_snapshot (
  trade_date TEXT NOT NULL, layer TEXT NOT NULL, symbol TEXT NOT NULL, meta TEXT NOT NULL,
  PRIMARY KEY(trade_date, layer, symbol)
);
CREATE TABLE IF NOT EXISTS agent_decision_archive (
  decision_id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, trade_date TEXT NOT NULL,
  symbol TEXT NOT NULL, rating TEXT NOT NULL, final_score REAL NOT NULL,
  verdict_reason TEXT NOT NULL, key_risk TEXT, bull_case TEXT NOT NULL,
  bear_case TEXT NOT NULL, signal_contrib TEXT NOT NULL, post_return_20d REAL
);
CREATE TABLE IF NOT EXISTS agent_daily_report (
  report_id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, trade_date TEXT NOT NULL UNIQUE,
  content_md TEXT NOT NULL, stats TEXT NOT NULL, status TEXT NOT NULL,
  created_at TEXT NOT NULL, confirmed_by TEXT, confirmed_at TEXT
);
CREATE TABLE IF NOT EXISTS agent_trace_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, trace_id TEXT NOT NULL, agent_name TEXT NOT NULL,
  event_type TEXT NOT NULL, model TEXT, input_summary TEXT, output_summary TEXT,
  prompt_tokens INTEGER NOT NULL, completion_tokens INTEGER NOT NULL,
  latency_ms INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trace ON agent_trace_log(trace_id, id);
CREATE TABLE IF NOT EXISTS paper_order (
  order_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, trace_id TEXT NOT NULL,
  symbol TEXT NOT NULL, side TEXT NOT NULL,
  quantity INTEGER NOT NULL, price REAL NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL,
  source_decision_id TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS paper_account (
  account_id TEXT PRIMARY KEY, cash REAL NOT NULL, equity REAL NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS paper_position (
  account_id TEXT NOT NULL, symbol TEXT NOT NULL, quantity INTEGER NOT NULL,
  avg_price REAL NOT NULL, PRIMARY KEY(account_id, symbol)
);
CREATE TABLE IF NOT EXISTS trade_approval (
  source_decision_id TEXT PRIMARY KEY, approved_by TEXT NOT NULL, approved_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS capital_gate_evidence (
  evidence_id TEXT PRIMARY KEY, gate_name TEXT NOT NULL, evidence_date TEXT NOT NULL,
  status TEXT NOT NULL, payload TEXT NOT NULL, attested_by TEXT NOT NULL,
  attested_role TEXT NOT NULL, key_id TEXT NOT NULL, prev_hash TEXT NOT NULL,
  evidence_hash TEXT NOT NULL UNIQUE,
  signature TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_capital_gate_date
ON capital_gate_evidence(gate_name, evidence_date, created_at);
CREATE TABLE IF NOT EXISTS live_order (
  client_order_id TEXT PRIMARY KEY, broker_order_id TEXT, account_id TEXT NOT NULL,
  source_decision_id TEXT NOT NULL UNIQUE, report_id TEXT NOT NULL, trace_id TEXT NOT NULL,
  symbol TEXT NOT NULL, side TEXT NOT NULL, order_type TEXT NOT NULL,
  quantity INTEGER NOT NULL, limit_price REAL NOT NULL, filled_quantity INTEGER NOT NULL,
  average_fill_price REAL, status TEXT NOT NULL, last_broker_sequence INTEGER NOT NULL,
  capital_scope_hash TEXT NOT NULL, capital_evidence_head TEXT NOT NULL,
  initiated_by TEXT NOT NULL, approved_by TEXT NOT NULL,
  adapter_name TEXT NOT NULL, adapter_code_hash TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_order_broker ON live_order(broker_order_id);
CREATE INDEX IF NOT EXISTS idx_live_order_status ON live_order(status, updated_at);
CREATE TABLE IF NOT EXISTS live_order_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
  client_order_id TEXT NOT NULL, event_type TEXT NOT NULL,
  from_status TEXT NOT NULL, to_status TEXT NOT NULL, broker_sequence INTEGER,
  payload TEXT NOT NULL, payload_hash TEXT NOT NULL, prev_hash TEXT NOT NULL,
  event_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_live_event_order
ON live_order_event(client_order_id, id);
"""


class Database:
    """Small DB-API wrapper with SQLite demo and MySQL 5.7 production support."""

    def __init__(self, url: str):
        self.url = url
        self._dialect = "sqlite" if url.startswith("sqlite:///") else "mysql"
        self._memory_conn: sqlite3.Connection | None = None
        if self._dialect == "sqlite":
            raw = url.removeprefix("sqlite:///")
            self.path = Path(raw).resolve() if raw != ":memory:" else Path(":memory:")
            if raw != ":memory:":
                self.path.parent.mkdir(parents=True, exist_ok=True)
            else:
                self._memory_conn = sqlite3.connect(":memory:", check_same_thread=False)
                self._memory_conn.row_factory = sqlite3.Row

    @property
    def dialect(self) -> str:
        return self._dialect

    def _connect(self):
        if self._dialect == "sqlite":
            if self._memory_conn is not None:
                return self._memory_conn
            conn = sqlite3.connect(self.path, timeout=30)
            conn.row_factory = sqlite3.Row
            return conn
        import pymysql

        parsed = urlparse(self.url.replace("mysql+pymysql://", "mysql://", 1))
        return pymysql.connect(
            host=parsed.hostname or "localhost",
            port=parsed.port or 3306,
            user=unquote(parsed.username or ""),
            password=unquote(parsed.password or ""),
            database=parsed.path.lstrip("/"),
            charset="utf8mb4",
            cursorclass=pymysql.cursors.DictCursor,
            autocommit=False,
        )

    @contextlib.contextmanager
    def connection(self) -> Iterator[Any]:
        conn = self._connect()
        try:
            yield conn
        finally:
            if conn is not self._memory_conn:
                conn.close()

    def _sql(self, sql: str) -> str:
        return sql if self._dialect == "sqlite" else sql.replace("?", "%s")

    def _params(self, params: Sequence[Any]) -> tuple[Any, ...]:
        if self._dialect == "sqlite":
            return tuple(params)
        adapted: list[Any] = []
        for value in params:
            if isinstance(value, str) and "T" in value and len(value) >= 19:
                try:
                    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
                except ValueError:
                    pass
                else:
                    if parsed.tzinfo is not None:
                        parsed = parsed.astimezone(UTC).replace(tzinfo=None)
                    value = parsed
            adapted.append(value)
        return tuple(adapted)

    def init_schema(self) -> None:
        if self._dialect != "sqlite":
            raise RuntimeError(
                "MySQL schema must be applied from scripts/pyfinopen_agent_schema.sql"
            )
        with self.connection() as conn:
            conn.executescript(SQLITE_SCHEMA)
            columns = {
                str(row[1]) for row in conn.execute("PRAGMA table_info(capital_gate_evidence)")
            }
            if "key_id" not in columns:
                conn.execute(
                    "ALTER TABLE capital_gate_evidence "
                    "ADD COLUMN key_id TEXT NOT NULL DEFAULT 'legacy-unsupported'"
                )
            order_columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(paper_order)")}
            if "account_id" not in order_columns:
                conn.execute(
                    "ALTER TABLE paper_order ADD COLUMN account_id TEXT NOT NULL DEFAULT 'demo'"
                )
            conn.commit()

    def execute(self, sql: str, params: Sequence[Any] = ()) -> int:
        with self.connection() as conn:
            cursor = conn.cursor()
            cursor.execute(self._sql(sql), self._params(params))
            conn.commit()
            return int(cursor.rowcount)

    def executemany(self, sql: str, rows: Iterable[Sequence[Any]]) -> int:
        values = list(rows)
        if not values:
            return 0
        with self.connection() as conn:
            cursor = conn.cursor()
            cursor.executemany(self._sql(sql), [self._params(row) for row in values])
            conn.commit()
            return int(cursor.rowcount)

    def query(self, sql: str, params: Sequence[Any] = ()) -> list[dict[str, Any]]:
        with self.connection() as conn:
            cursor = conn.cursor()
            cursor.execute(self._sql(sql), self._params(params))
            return [dict(row) for row in cursor.fetchall()]

    def one(self, sql: str, params: Sequence[Any] = ()) -> dict[str, Any] | None:
        rows = self.query(sql, params)
        return rows[0] if rows else None

    def scalar(self, sql: str, params: Sequence[Any] = ()) -> Any:
        row = self.one(sql, params)
        return next(iter(row.values())) if row else None

    def ping(self) -> bool:
        try:
            return self.scalar("SELECT 1") == 1
        except Exception:
            return False
