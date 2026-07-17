from __future__ import annotations

import json

from finagent.capital_gate import (
    deployed_strategy_hash,
    evaluate_capital_gate,
    generate_ed25519_keypair,
    reconcile_and_record_paper_session,
    record_capital_evidence,
)
from finagent.config import Settings

HASH_A = "a" * 64
HASH_B = "b" * 64
HASH_C = "c" * 64
ROLES = ["automation", "investment", "risk", "data", "broker_audit"]
SIGNING_KEYS: dict[str, dict[str, str]] = {}
PUBLIC_KEYRING: dict[str, dict[str, str]] = {}
for key_role in ROLES:
    private_key, public_key = generate_ed25519_keypair()
    key_id = f"{key_role}-v1"
    SIGNING_KEYS[key_role] = {"key_id": key_id, "private_key": private_key}
    PUBLIC_KEYRING[key_role] = {key_id: public_key}


def _settings() -> Settings:
    return Settings(
        broker_adapter_name="institutional-http-gateway",
        broker_adapter_code_hash=HASH_A,
        capital_signing_keys=json.dumps(SIGNING_KEYS),
        capital_public_keyring=json.dumps(PUBLIC_KEYRING),
    )


def _record_oos(
    db,
    settings: Settings,
    *,
    strategy_hash: str | None = None,
    transaction_cost_bps: float = 15,
    slippage_bps: float = 10,
):
    return record_capital_evidence(
        db,
        settings,
        gate_name="real_oos",
        evidence_date="2026-07-14",
        attested_by="risk_lead",
        attested_role="risk",
        payload={
            "dataset_id": "pyfinopen-prod-snapshot-20260714",
            "dataset_kind": "real",
            "strategy_hash": strategy_hash or deployed_strategy_hash(settings),
            "oos_days": 252,
            "sharpe": 1.1,
            "max_drawdown": 0.12,
            "total_return": 0.18,
            "benchmark_total_return": 0.10,
            "transaction_cost_bps": transaction_cost_bps,
            "slippage_bps": slippage_bps,
            "costs_include_stamp_duty": True,
            "survivorship_bias_controlled": True,
            "point_in_time_data": True,
            "parameter_locked_before_oos": True,
        },
    )


def _record_broker_audit(db, settings: Settings) -> None:
    record_capital_evidence(
        db,
        settings,
        gate_name="broker_audit",
        evidence_date="2026-07-14",
        attested_by="broker_audit_lead",
        attested_role="broker_audit",
        payload={
            "adapter_name": "institutional-http-gateway",
            "adapter_code_hash": HASH_A,
            "test_report_hash": HASH_C,
            "environment": "broker_sandbox",
            "reviewers": ["reviewer_one", "reviewer_two"],
            "scenarios": [
                "limit_order",
                "cancel",
                "partial_fill",
                "disconnect_reconnect",
                "duplicate_callback",
                "rejected_order",
                "price_limit",
                "lot_size",
                "kill_switch",
                "reconciliation",
                "account_snapshot",
                "realtime_quote",
                "quote_staleness",
                "market_phase",
                "daily_loss",
                "exposure_and_turnover_limits",
            ],
            "no_open_critical_findings": True,
        },
    )


def _record_reconciliations(db, settings: Settings) -> None:
    dates = db.query(
        "SELECT DISTINCT trade_date FROM sys_daily_price_qfq ORDER BY trade_date DESC LIMIT 60"
    )
    for row in reversed(dates):
        record_capital_evidence(
            db,
            settings,
            gate_name="paper_reconciliation",
            evidence_date=str(row["trade_date"]),
            attested_by="paper_reconciliation_job",
            attested_role="automation",
            payload={
                "account_id": "institutional-paper",
                "internal_ledger_hash": HASH_A,
                "external_statement_hash": HASH_B,
                "cash_difference_abs": 0,
                "equity_difference_abs": 0,
                "position_difference_count": 0,
                "order_difference_count": 0,
                "unmatched_event_count": 0,
                "session_complete": True,
            },
        )


def test_complete_signed_evidence_set_passes_machine_gate(demo_db) -> None:
    settings = _settings()
    _record_oos(demo_db, settings)
    _record_reconciliations(demo_db, settings)
    _record_broker_audit(demo_db, settings)

    before_signoff = evaluate_capital_gate(settings, demo_db)
    assert before_signoff["capital_ledger_integrity"] is True
    assert before_signoff["capital_checks"] == {
        "real_oos_gate_passed": True,
        "paper_trading_60_sessions": True,
        "paper_reconciliation_clean": True,
        "three_party_signoff": False,
        "broker_adapter_audited": True,
    }

    scope_hash = before_signoff["capital_scope_hash"]
    for role in ["investment", "risk", "data"]:
        record_capital_evidence(
            demo_db,
            settings,
            gate_name="signoff",
            evidence_date="2026-07-14",
            attested_by=f"{role}_lead",
            attested_role=role,
            payload={
                "role": role,
                "scope_hash": scope_hash,
                "decision": "approve",
                "comment": "approved for controlled capital gate test",
            },
        )

    verifier_only = settings.model_copy(update={"capital_signing_keys": None})
    result = evaluate_capital_gate(verifier_only, demo_db)
    assert result["capital_evidence_ready"] is True
    assert result["paper_reconciliation_sessions"] == 60
    assert result["capital_blockers"] == []

    _record_broker_audit(demo_db, settings)
    changed_scope = evaluate_capital_gate(verifier_only, demo_db)
    assert changed_scope["capital_checks"]["three_party_signoff"] is False
    assert changed_scope["capital_scope_hash"] != scope_hash


def test_tampering_breaks_entire_capital_gate(demo_db) -> None:
    settings = _settings()
    _record_oos(demo_db, settings)
    demo_db.execute("UPDATE capital_gate_evidence SET payload='{}'")

    result = evaluate_capital_gate(settings, demo_db)

    assert result["capital_ledger_integrity"] is False
    assert result["capital_evidence_ready"] is False
    assert not any(result["capital_checks"].values())
    assert result["capital_ledger_errors"]


def test_unknown_public_key_breaks_verification(demo_db) -> None:
    settings = _settings()
    _record_oos(demo_db, settings)

    result = evaluate_capital_gate(
        settings.model_copy(update={"capital_public_keyring": "{}"}), demo_db
    )

    assert result["capital_ledger_integrity"] is False
    assert "public key not configured" in result["capital_ledger_errors"][0]


def test_oos_must_match_deployed_strategy_and_live_cost_assumptions(demo_db) -> None:
    settings = _settings()
    wrong_strategy = _record_oos(demo_db, settings, strategy_hash=HASH_B)
    assert wrong_strategy["status"] == "failed"

    stricter_live_costs = settings.model_copy(update={"transaction_cost_bps": 20.0})
    under_costed = _record_oos(
        demo_db,
        stricter_live_costs,
        transaction_cost_bps=15,
    )
    assert under_costed["status"] == "failed"
    assert (
        evaluate_capital_gate(stricter_live_costs, demo_db)["capital_checks"][
            "real_oos_gate_passed"
        ]
        is False
    )


def test_nonzero_reconciliation_does_not_count_as_clean_session(demo_db) -> None:
    settings = _settings()
    row = record_capital_evidence(
        demo_db,
        settings,
        gate_name="paper_reconciliation",
        evidence_date="2026-07-14",
        attested_by="paper_reconciliation_job",
        attested_role="automation",
        payload={
            "account_id": "institutional-paper",
            "internal_ledger_hash": HASH_A,
            "external_statement_hash": HASH_B,
            "cash_difference_abs": 1.0,
            "equity_difference_abs": 0,
            "position_difference_count": 0,
            "order_difference_count": 0,
            "unmatched_event_count": 0,
            "session_complete": True,
        },
    )

    result = evaluate_capital_gate(settings, demo_db)

    assert row["status"] == "failed"
    assert result["paper_reconciliation_sessions"] == 0
    assert result["capital_checks"]["paper_reconciliation_clean"] is False


def test_reconciliation_computes_differences_from_external_statement(demo_db) -> None:
    settings = _settings()
    account = demo_db.one("SELECT * FROM paper_account WHERE account_id='demo'") or {}
    result = reconcile_and_record_paper_session(
        demo_db,
        settings,
        evidence_date="2026-07-14",
        attested_by="paper_reconciliation_job",
        external_snapshot={
            "account_id": "demo",
            "cash": float(account["cash"]),
            "equity": float(account["equity"]),
            "positions": [],
            "orders": [],
            "unmatched_event_count": 0,
            "session_complete": True,
        },
    )

    assert result["evidence"]["status"] == "passed"
    assert result["reconciliation"]["cash_difference_abs"] == 0
    assert result["reconciliation"]["position_difference_count"] == 0


def test_reconciliation_rejects_statement_mismatch(demo_db) -> None:
    settings = _settings()
    account = demo_db.one("SELECT * FROM paper_account WHERE account_id='demo'") or {}
    result = reconcile_and_record_paper_session(
        demo_db,
        settings,
        evidence_date="2026-07-14",
        attested_by="paper_reconciliation_job",
        external_snapshot={
            "account_id": "demo",
            "cash": float(account["cash"]) - 10,
            "equity": float(account["equity"]),
            "positions": [{"symbol": "600519", "quantity": 100, "avg_price": 10}],
            "orders": [],
            "unmatched_event_count": 1,
            "session_complete": True,
        },
    )

    assert result["evidence"]["status"] == "failed"
    assert result["reconciliation"]["cash_difference_abs"] == 10
    assert result["reconciliation"]["position_difference_count"] == 1
    assert result["reconciliation"]["unmatched_event_count"] == 1
