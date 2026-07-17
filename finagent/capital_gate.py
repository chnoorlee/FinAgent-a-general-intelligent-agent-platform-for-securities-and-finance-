from __future__ import annotations

import base64
import hashlib
import json
import uuid
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any, Literal

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
from pydantic import BaseModel, Field, field_validator

from finagent.config import Settings
from finagent.db import Database

ZERO_HASH = "0" * 64
HASH_PATTERN = r"^[0-9a-f]{64}$"
SIGNOFF_ROLES = {"investment", "risk", "data"}
REQUIRED_BROKER_SCENARIOS = {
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
}

CAPITAL_GATE_LABELS = {
    "real_oos_gate_passed": "真实数据样本外硬门槛尚未通过",
    "paper_trading_60_sessions": "尚无连续模拟盘交易日证据",
    "paper_reconciliation_clean": "尚无连续模拟盘零对账差异证据",
    "three_party_signoff": "投资、风控、数据三方尚未对同一证据范围签字",
    "broker_adapter_audited": "真实 BrokerAdapter 尚未配置并通过双人审计",
}


def deployed_strategy_hash(settings: Settings) -> str:
    """Fingerprint deployed decision code and material model/risk configuration."""
    package_root = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for source in sorted(package_root.rglob("*.py")):
        if "__pycache__" in source.parts:
            continue
        relative = source.relative_to(package_root).as_posix()
        digest.update(relative.encode("utf-8"))
        digest.update(b"\0")
        digest.update(source.read_bytes())
        digest.update(b"\0")
    material_config = {
        "deepseek_t1_model": settings.deepseek_t1_model,
        "deepseek_t2_model": settings.deepseek_t2_model,
        "embedding_model": settings.embedding_model,
        "embedding_dimension": settings.embedding_dimension,
        "max_symbol_weight": settings.max_symbol_weight,
        "max_industry_weight": settings.max_industry_weight,
        "min_20d_amount": settings.min_20d_amount,
        "transaction_cost_bps": settings.transaction_cost_bps,
        "slippage_bps": settings.slippage_bps,
        "max_live_limit_deviation": settings.max_live_limit_deviation,
        "broker_account_max_age_seconds": settings.broker_account_max_age_seconds,
        "broker_quote_max_age_seconds": settings.broker_quote_max_age_seconds,
        "max_live_report_age_hours": settings.max_live_report_age_hours,
        "max_live_daily_loss": settings.max_live_daily_loss,
        "max_live_gross_exposure": settings.max_live_gross_exposure,
        "max_live_daily_turnover": settings.max_live_daily_turnover,
        "max_live_open_orders": settings.max_live_open_orders,
        "max_live_daily_orders": settings.max_live_daily_orders,
    }
    digest.update(_canonical(material_config).encode("utf-8"))
    return digest.hexdigest()


class RealOOSEvidence(BaseModel):
    dataset_id: str = Field(min_length=3, max_length=191)
    dataset_kind: Literal["real"]
    strategy_hash: str = Field(pattern=HASH_PATTERN)
    oos_days: int = Field(gt=0)
    sharpe: float
    max_drawdown: float = Field(ge=0, le=1)
    total_return: float
    benchmark_total_return: float
    transaction_cost_bps: float = Field(ge=0)
    slippage_bps: float = Field(ge=0)
    costs_include_stamp_duty: bool
    survivorship_bias_controlled: bool
    point_in_time_data: bool
    parameter_locked_before_oos: bool


class PaperReconciliationEvidence(BaseModel):
    account_id: str = Field(min_length=1, max_length=64)
    internal_ledger_hash: str = Field(pattern=HASH_PATTERN)
    external_statement_hash: str = Field(pattern=HASH_PATTERN)
    cash_difference_abs: float = Field(ge=0)
    equity_difference_abs: float = Field(ge=0)
    position_difference_count: int = Field(ge=0)
    order_difference_count: int = Field(ge=0)
    unmatched_event_count: int = Field(ge=0)
    session_complete: bool


class StatementPosition(BaseModel):
    symbol: str = Field(pattern=r"^\d{6}$")
    quantity: int = Field(ge=0)
    avg_price: float = Field(ge=0)


class StatementOrder(BaseModel):
    order_id: str = Field(min_length=1, max_length=191)
    symbol: str = Field(pattern=r"^\d{6}$")
    side: Literal["buy", "sell"]
    quantity: int = Field(gt=0)
    price: float = Field(gt=0)
    status: str = Field(min_length=1, max_length=32)


class PaperAccountStatement(BaseModel):
    account_id: str = Field(min_length=1, max_length=64)
    cash: float
    equity: float
    positions: list[StatementPosition]
    orders: list[StatementOrder]
    unmatched_event_count: int = Field(default=0, ge=0)
    session_complete: bool


class BrokerAuditEvidence(BaseModel):
    adapter_name: str = Field(min_length=2, max_length=191)
    adapter_code_hash: str = Field(pattern=HASH_PATTERN)
    test_report_hash: str = Field(pattern=HASH_PATTERN)
    environment: Literal["broker_sandbox"]
    reviewers: list[str] = Field(min_length=2, max_length=10)
    scenarios: list[str] = Field(min_length=1)
    no_open_critical_findings: bool

    @field_validator("reviewers")
    @classmethod
    def reviewers_must_be_unique(cls, value: list[str]) -> list[str]:
        cleaned = [item.strip() for item in value if item.strip()]
        if len(set(cleaned)) < 2:
            raise ValueError("broker audit requires two distinct named reviewers")
        return cleaned


class SignoffEvidence(BaseModel):
    role: Literal["investment", "risk", "data"]
    scope_hash: str = Field(pattern=HASH_PATTERN)
    decision: Literal["approve"]
    comment: str = Field(min_length=1, max_length=2_000)


class KillSwitchClearanceEvidence(BaseModel):
    clearance_id: str = Field(pattern=r"^clear_[0-9a-f]{32}$")
    role: Literal["investment", "risk"]
    kill_switch_hash: str = Field(pattern=HASH_PATTERN)
    decision: Literal["approve"]
    comment: str = Field(min_length=1, max_length=2_000)


def _canonical(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _text_date(value: Any) -> str:
    if isinstance(value, date | datetime):
        return value.date().isoformat() if isinstance(value, datetime) else value.isoformat()
    return str(value)[:10]


def _text_datetime(value: Any) -> str:
    if isinstance(value, datetime):
        return value.replace(tzinfo=None).isoformat(timespec="microseconds")
    return str(value)


def generate_ed25519_keypair() -> tuple[str, str]:
    """Generate one base64 raw Ed25519 private/public key pair for offline provisioning."""
    private = Ed25519PrivateKey.generate()
    private_raw = private.private_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PrivateFormat.Raw,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_raw = private.public_key().public_bytes(
        encoding=serialization.Encoding.Raw,
        format=serialization.PublicFormat.Raw,
    )
    return (
        base64.b64encode(private_raw).decode("ascii"),
        base64.b64encode(public_raw).decode("ascii"),
    )


def _decode_key(encoded: str, *, label: str) -> bytes:
    try:
        raw = base64.b64decode(encoded, validate=True)
    except ValueError as exc:
        raise ValueError(f"{label} must be valid base64") from exc
    if len(raw) != 32:
        raise ValueError(f"{label} must decode to exactly 32 bytes")
    return raw


def _signing_key(settings: Settings, role: str) -> tuple[str, Ed25519PrivateKey]:
    if settings.capital_signing_keys is None:
        raise PermissionError(f"no capital signing key loaded for role {role}")
    try:
        keyring = json.loads(settings.capital_signing_keys.get_secret_value())
        entry = keyring[role]
        key_id = str(entry["key_id"])
        encoded = str(entry["private_key"])
    except (KeyError, TypeError, json.JSONDecodeError) as exc:
        raise PermissionError(f"no valid capital signing key loaded for role {role}") from exc
    if not key_id or len(key_id) > 64:
        raise ValueError("capital signing key_id must contain 1-64 characters")
    private = Ed25519PrivateKey.from_private_bytes(
        _decode_key(encoded, label=f"private key {key_id}")
    )
    return key_id, private


def _verification_key(settings: Settings, role: str, key_id: str) -> Ed25519PublicKey:
    try:
        keyring = json.loads(settings.capital_public_keyring)
        encoded = str(keyring[role][key_id])
    except (KeyError, TypeError, json.JSONDecodeError) as exc:
        raise PermissionError(f"public key not configured for {role}/{key_id}") from exc
    return Ed25519PublicKey.from_public_bytes(
        _decode_key(encoded, label=f"public key {role}/{key_id}")
    )


def _validated_payload(gate_name: str, role: str, payload: dict[str, Any]) -> BaseModel:
    if gate_name == "real_oos":
        if role != "risk":
            raise PermissionError("real OOS evidence must be attested by risk")
        return RealOOSEvidence.model_validate(payload)
    if gate_name == "paper_reconciliation":
        if role != "automation":
            raise PermissionError("paper reconciliation must be attested by automation")
        return PaperReconciliationEvidence.model_validate(payload)
    if gate_name == "broker_audit":
        if role != "broker_audit":
            raise PermissionError("broker audit evidence requires broker_audit role")
        return BrokerAuditEvidence.model_validate(payload)
    if gate_name == "signoff":
        if role not in SIGNOFF_ROLES:
            raise PermissionError("signoff role must be investment, risk, or data")
        model = SignoffEvidence.model_validate(payload)
        if model.role != role:
            raise PermissionError("signoff payload role does not match attesting role")
        return model
    if gate_name == "kill_switch_clearance":
        if role not in {"investment", "risk"}:
            raise PermissionError("kill-switch clearance requires investment or risk role")
        model = KillSwitchClearanceEvidence.model_validate(payload)
        if model.role != role:
            raise PermissionError("kill-switch clearance role does not match attesting role")
        return model
    raise ValueError(f"unsupported capital evidence gate: {gate_name}")


def _policy_passes(gate_name: str, model: BaseModel, settings: Settings) -> bool:
    if gate_name == "real_oos":
        evidence = RealOOSEvidence.model_validate(model)
        return (
            evidence.strategy_hash == deployed_strategy_hash(settings)
            and evidence.oos_days >= settings.min_oos_days
            and evidence.sharpe >= settings.min_oos_sharpe
            and evidence.max_drawdown <= settings.max_oos_drawdown
            and evidence.total_return > 0
            and evidence.total_return > evidence.benchmark_total_return
            and evidence.transaction_cost_bps >= settings.transaction_cost_bps
            and evidence.slippage_bps >= settings.slippage_bps
            and evidence.costs_include_stamp_duty
            and evidence.survivorship_bias_controlled
            and evidence.point_in_time_data
            and evidence.parameter_locked_before_oos
        )
    if gate_name == "paper_reconciliation":
        evidence = PaperReconciliationEvidence.model_validate(model)
        return (
            evidence.session_complete
            and evidence.cash_difference_abs <= settings.max_reconciliation_cash_difference
            and evidence.equity_difference_abs <= settings.max_reconciliation_cash_difference
            and evidence.position_difference_count == 0
            and evidence.order_difference_count == 0
            and evidence.unmatched_event_count == 0
        )
    if gate_name == "broker_audit":
        evidence = BrokerAuditEvidence.model_validate(model)
        configured = settings.broker_adapter_name.strip()
        code_hash = settings.broker_adapter_code_hash or ""
        return (
            configured not in {"", "none", "mock"}
            and evidence.adapter_name == configured
            and evidence.adapter_code_hash == code_hash
            and REQUIRED_BROKER_SCENARIOS.issubset(set(evidence.scenarios))
            and evidence.no_open_critical_findings
        )
    if gate_name == "signoff":
        return SignoffEvidence.model_validate(model).decision == "approve"
    if gate_name == "kill_switch_clearance":
        return KillSwitchClearanceEvidence.model_validate(model).decision == "approve"
    return False


def _hash_material(
    *,
    gate_name: str,
    evidence_date: str,
    status: str,
    payload: dict[str, Any],
    attested_by: str,
    attested_role: str,
    key_id: str,
    created_at: str,
    prev_hash: str,
) -> str:
    material = {
        "gate_name": gate_name,
        "evidence_date": evidence_date,
        "status": status,
        "payload": payload,
        "attested_by": attested_by,
        "attested_role": attested_role,
        "key_id": key_id,
        "created_at": created_at,
        "prev_hash": prev_hash,
    }
    return hashlib.sha256(_canonical(material).encode("utf-8")).hexdigest()


def record_capital_evidence(
    db: Database,
    settings: Settings,
    *,
    gate_name: str,
    evidence_date: str | date,
    payload: dict[str, Any],
    attested_by: str,
    attested_role: str,
) -> dict[str, Any]:
    """Append one role-signed, hash-chained capital-gate evidence record."""
    operator = attested_by.strip()
    if not operator:
        raise ValueError("capital evidence requires a named attester")
    normalized = _validated_payload(gate_name, attested_role, payload)
    normalized_payload = normalized.model_dump(mode="json")
    key_id, private_key = _signing_key(settings, attested_role)
    day = evidence_date.isoformat() if isinstance(evidence_date, date) else str(evidence_date)
    day = date.fromisoformat(day[:10]).isoformat()
    created_at = datetime.now(UTC).replace(tzinfo=None).isoformat(timespec="microseconds")
    status = "passed" if _policy_passes(gate_name, normalized, settings) else "failed"
    evidence_id = "cev_" + uuid.uuid4().hex

    with db.connection() as connection:
        cursor = connection.cursor()
        try:
            if db.dialect == "sqlite":
                cursor.execute("BEGIN IMMEDIATE")
                lock = ""
            else:
                lock = " FOR UPDATE"
            cursor.execute(
                db._sql(
                    "SELECT evidence_hash FROM capital_gate_evidence "
                    f"ORDER BY created_at DESC,evidence_id DESC LIMIT 1{lock}"
                )
            )
            row = cursor.fetchone()
            prev_hash = str(dict(row)["evidence_hash"]) if row is not None else ZERO_HASH
            evidence_hash = _hash_material(
                gate_name=gate_name,
                evidence_date=day,
                status=status,
                payload=normalized_payload,
                attested_by=operator,
                attested_role=attested_role,
                key_id=key_id,
                created_at=created_at,
                prev_hash=prev_hash,
            )
            signature = base64.b64encode(private_key.sign(evidence_hash.encode("ascii"))).decode(
                "ascii"
            )
            cursor.execute(
                db._sql(
                    """INSERT INTO capital_gate_evidence
                    (evidence_id,gate_name,evidence_date,status,payload,attested_by,
                     attested_role,key_id,prev_hash,evidence_hash,signature,created_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"""
                ),
                db._params(
                    (
                        evidence_id,
                        gate_name,
                        day,
                        status,
                        _canonical(normalized_payload),
                        operator,
                        attested_role,
                        key_id,
                        prev_hash,
                        evidence_hash,
                        signature,
                        created_at,
                    )
                ),
            )
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return db.one("SELECT * FROM capital_gate_evidence WHERE evidence_id=?", (evidence_id,)) or {}


def _snapshot_hash(snapshot: dict[str, Any]) -> str:
    return hashlib.sha256(_canonical(snapshot).encode("utf-8")).hexdigest()


def reconcile_and_record_paper_session(
    db: Database,
    settings: Settings,
    *,
    evidence_date: str | date,
    external_snapshot: dict[str, Any],
    attested_by: str,
) -> dict[str, Any]:
    """Compare an external paper-broker statement with the internal ledger and sign the result."""
    external = PaperAccountStatement.model_validate(external_snapshot)
    account = db.one(
        "SELECT account_id,cash,equity FROM paper_account WHERE account_id=?",
        (external.account_id,),
    )
    if not account:
        raise KeyError(f"paper account not found: {external.account_id}")
    internal_positions = db.query(
        "SELECT symbol,quantity,avg_price FROM paper_position WHERE account_id=? ORDER BY symbol",
        (external.account_id,),
    )
    internal_orders = db.query(
        "SELECT order_id,symbol,side,quantity,price,status FROM paper_order "
        "WHERE account_id=? ORDER BY order_id",
        (external.account_id,),
    )
    internal = {
        "account_id": str(account["account_id"]),
        "cash": float(account["cash"]),
        "equity": float(account["equity"]),
        "positions": [
            {
                "symbol": str(row["symbol"]),
                "quantity": int(row["quantity"]),
                "avg_price": float(row["avg_price"]),
            }
            for row in internal_positions
        ],
        "orders": [
            {
                "order_id": str(row["order_id"]),
                "symbol": str(row["symbol"]),
                "side": str(row["side"]),
                "quantity": int(row["quantity"]),
                "price": float(row["price"]),
                "status": str(row["status"]),
            }
            for row in internal_orders
        ],
    }
    external_data = external.model_dump(mode="json")
    internal_position_map = {row["symbol"]: row for row in internal["positions"]}
    external_position_map = {row["symbol"]: row for row in external_data["positions"]}
    position_difference_count = sum(
        1
        for symbol in set(internal_position_map) | set(external_position_map)
        if internal_position_map.get(symbol) != external_position_map.get(symbol)
    )
    internal_order_map = {row["order_id"]: row for row in internal["orders"]}
    external_order_map = {row["order_id"]: row for row in external_data["orders"]}
    order_difference_count = sum(
        1
        for order_id in set(internal_order_map) | set(external_order_map)
        if internal_order_map.get(order_id) != external_order_map.get(order_id)
    )
    evidence = record_capital_evidence(
        db,
        settings,
        gate_name="paper_reconciliation",
        evidence_date=evidence_date,
        attested_by=attested_by,
        attested_role="automation",
        payload={
            "account_id": external.account_id,
            "internal_ledger_hash": _snapshot_hash(internal),
            "external_statement_hash": _snapshot_hash(external_data),
            "cash_difference_abs": abs(float(account["cash"]) - external.cash),
            "equity_difference_abs": abs(float(account["equity"]) - external.equity),
            "position_difference_count": position_difference_count,
            "order_difference_count": order_difference_count,
            "unmatched_event_count": external.unmatched_event_count,
            "session_complete": external.session_complete,
        },
    )
    return {
        "evidence": evidence,
        "reconciliation": json.loads(str(evidence["payload"])),
    }


def verify_capital_ledger(
    db: Database, settings: Settings
) -> tuple[bool, list[dict[str, Any]], list[str]]:
    """Verify chain links, role signatures, schemas, and stored hashes for every record."""
    try:
        rows = db.query("SELECT * FROM capital_gate_evidence ORDER BY created_at,evidence_id")
    except Exception as exc:
        return False, [], [f"capital evidence table unavailable: {type(exc).__name__}"]
    previous = ZERO_HASH
    verified: list[dict[str, Any]] = []
    errors: list[str] = []
    for row in rows:
        evidence_id = str(row["evidence_id"])
        try:
            payload = json.loads(str(row["payload"]))
            model = _validated_payload(str(row["gate_name"]), str(row["attested_role"]), payload)
            payload = model.model_dump(mode="json")
            public_key = _verification_key(
                settings,
                str(row["attested_role"]),
                str(row["key_id"]),
            )
            if str(row["prev_hash"]) != previous:
                raise ValueError("chain predecessor mismatch")
            expected_hash = _hash_material(
                gate_name=str(row["gate_name"]),
                evidence_date=_text_date(row["evidence_date"]),
                status=str(row["status"]),
                payload=payload,
                attested_by=str(row["attested_by"]),
                attested_role=str(row["attested_role"]),
                key_id=str(row["key_id"]),
                created_at=_text_datetime(row["created_at"]),
                prev_hash=previous,
            )
            if expected_hash != str(row["evidence_hash"]):
                raise ValueError("evidence hash mismatch")
            try:
                public_key.verify(
                    base64.b64decode(str(row["signature"]), validate=True),
                    expected_hash.encode("ascii"),
                )
            except (InvalidSignature, ValueError) as exc:
                raise ValueError("role signature mismatch") from exc
            previous = expected_hash
            verified.append({**row, "payload": payload, "policy_model": model})
        except Exception as exc:
            errors.append(f"{evidence_id}: {type(exc).__name__}: {exc}")
            break
    return not errors, verified, errors


def _scope_hash(rows: list[dict[str, Any]]) -> str:
    return hashlib.sha256(
        _canonical([str(row["evidence_hash"]) for row in rows]).encode("utf-8")
    ).hexdigest()


def evaluate_capital_gate(settings: Settings, db: Database) -> dict[str, Any]:
    integrity, rows, errors = verify_capital_ledger(db, settings)
    policy_rows = [
        row for row in rows if _policy_passes(str(row["gate_name"]), row["policy_model"], settings)
    ]
    latest_by_gate: dict[str, dict[str, Any]] = {}
    for row in policy_rows:
        latest_by_gate[str(row["gate_name"])] = row

    reconciliations: dict[str, dict[str, Any]] = {}
    for row in rows:
        if row["gate_name"] == "paper_reconciliation":
            reconciliations[_text_date(row["evidence_date"])] = row
    passed_reconciliation_dates = {
        day
        for day, row in reconciliations.items()
        if _policy_passes("paper_reconciliation", row["policy_model"], settings)
    }
    try:
        market_rows = db.query(
            "SELECT DISTINCT trade_date FROM sys_daily_price_qfq ORDER BY trade_date DESC LIMIT ?",
            (settings.min_paper_sessions,),
        )
    except Exception:
        market_rows = []
    market_dates = [_text_date(row["trade_date"]) for row in market_rows]
    required_dates = set(market_dates)
    paper_sessions = len(passed_reconciliation_dates) >= settings.min_paper_sessions
    paper_clean = len(required_dates) == settings.min_paper_sessions and required_dates.issubset(
        passed_reconciliation_dates
    )

    dependencies: list[dict[str, Any]] = []
    if "real_oos" in latest_by_gate:
        dependencies.append(latest_by_gate["real_oos"])
    dependencies.extend(
        sorted(
            [row for day, row in reconciliations.items() if day in required_dates],
            key=lambda row: _text_date(row["evidence_date"]),
        )
    )
    if "broker_audit" in latest_by_gate:
        dependencies.append(latest_by_gate["broker_audit"])
    scope_hash = _scope_hash(dependencies)
    signoff_roles = {
        str(row["attested_role"])
        for row in policy_rows
        if row["gate_name"] == "signoff" and row["payload"]["scope_hash"] == scope_hash
    }
    checks = {
        "real_oos_gate_passed": "real_oos" in latest_by_gate,
        "paper_trading_60_sessions": paper_sessions,
        "paper_reconciliation_clean": paper_clean,
        "three_party_signoff": SIGNOFF_ROLES.issubset(signoff_roles),
        "broker_adapter_audited": "broker_audit" in latest_by_gate,
    }
    if not integrity:
        checks = {name: False for name in checks}
    blockers = [label for name, label in CAPITAL_GATE_LABELS.items() if not checks[name]]
    if not integrity:
        blockers.insert(0, "资本证据账本哈希链或角色签名校验失败")
    return {
        "capital_checks": checks,
        "capital_evidence_ready": integrity and all(checks.values()),
        "capital_ledger_integrity": integrity,
        "capital_ledger_errors": errors,
        "capital_scope_hash": scope_hash,
        "capital_evidence_head": (
            str(rows[-1]["evidence_hash"]) if integrity and rows else ZERO_HASH
        ),
        "deployed_strategy_hash": deployed_strategy_hash(settings),
        "capital_evidence_count": len(rows),
        "paper_reconciliation_sessions": len(passed_reconciliation_dates),
        "required_paper_sessions": settings.min_paper_sessions,
        "capital_blockers": blockers,
    }
