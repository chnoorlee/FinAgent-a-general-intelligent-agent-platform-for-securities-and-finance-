from __future__ import annotations

import sqlite3

from finagent.db import Database


def test_sqlite_runtime_schema_upgrades_legacy_capital_and_order_columns(tmp_path) -> None:
    path = tmp_path / "legacy.db"
    with sqlite3.connect(path) as connection:
        connection.executescript(
            """
            CREATE TABLE paper_order (
              order_id TEXT PRIMARY KEY, trace_id TEXT NOT NULL, symbol TEXT NOT NULL,
              side TEXT NOT NULL, quantity INTEGER NOT NULL, price REAL NOT NULL,
              status TEXT NOT NULL, created_at TEXT NOT NULL,
              source_decision_id TEXT NOT NULL UNIQUE
            );
            CREATE TABLE capital_gate_evidence (
              evidence_id TEXT PRIMARY KEY, gate_name TEXT NOT NULL,
              evidence_date TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL,
              attested_by TEXT NOT NULL, attested_role TEXT NOT NULL,
              prev_hash TEXT NOT NULL, evidence_hash TEXT NOT NULL UNIQUE,
              signature TEXT NOT NULL, created_at TEXT NOT NULL
            );
            """
        )

    db = Database(f"sqlite:///{path.as_posix()}")
    db.init_schema()

    with sqlite3.connect(path) as connection:
        order_columns = {
            str(row[1]) for row in connection.execute("PRAGMA table_info(paper_order)")
        }
        evidence_columns = {
            str(row[1]) for row in connection.execute("PRAGMA table_info(capital_gate_evidence)")
        }
    assert "account_id" in order_columns
    assert "key_id" in evidence_columns
