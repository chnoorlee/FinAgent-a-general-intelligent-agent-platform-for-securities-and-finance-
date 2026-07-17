from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, date, datetime
from decimal import ROUND_FLOOR, Decimal
from typing import Any
from zoneinfo import ZoneInfo

from finagent.agents.trader_coordinator import TradeIntent, pre_trade_check
from finagent.config import Settings
from finagent.db import Database
from finagent.execution.adapter import (
    BrokerAdapter,
    BrokerAuthenticationError,
    BrokerError,
    BrokerRejectedError,
    BrokerUncertainStateError,
)
from finagent.execution.models import (
    TERMINAL_STATUSES,
    BrokerAccountSnapshot,
    BrokerOrderSnapshot,
    BrokerQuoteSnapshot,
    LiveOrderRequest,
    MarketPhase,
    OrderSide,
    OrderStatus,
    assert_transition,
)
from finagent.harness.budget import KillSwitch
from finagent.harness.trace import TraceLogger

ZERO_HASH = "0" * 64


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _execution_authorization(settings: Settings, db: Database) -> dict[str, Any]:
    from finagent.readiness import runtime_readiness

    return runtime_readiness(settings, db)


def _canonical(value: Any) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )


def _row(cursor: Any) -> dict[str, Any] | None:
    value = cursor.fetchone()
    return dict(value) if value is not None else None


def _rows(cursor: Any) -> list[dict[str, Any]]:
    return [dict(value) for value in cursor.fetchall()]


def _created_at_utc_date(value: Any) -> date:
    timestamp = value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
    return timestamp.date()


def _event_hash(
    *,
    event_id: str,
    client_order_id: str,
    event_type: str,
    from_status: str,
    to_status: str,
    broker_sequence: int | None,
    payload_hash: str,
    prev_hash: str,
    created_at: str,
) -> str:
    return hashlib.sha256(
        _canonical(
            {
                "event_id": event_id,
                "client_order_id": client_order_id,
                "event_type": event_type,
                "from_status": from_status,
                "to_status": to_status,
                "broker_sequence": broker_sequence,
                "payload_hash": payload_hash,
                "prev_hash": prev_hash,
                "created_at": created_at,
            }
        ).encode("utf-8")
    ).hexdigest()


def _append_event(
    db: Database,
    cursor: Any,
    *,
    event_id: str,
    client_order_id: str,
    event_type: str,
    from_status: str,
    to_status: str,
    broker_sequence: int | None,
    payload: dict[str, Any],
    created_at: str,
) -> None:
    lock = " FOR UPDATE" if db.dialect == "mysql" else ""
    cursor.execute(
        db._sql(f"SELECT event_hash FROM live_order_event ORDER BY id DESC LIMIT 1{lock}")
    )
    previous = _row(cursor)
    prev_hash = str(previous["event_hash"]) if previous else ZERO_HASH
    payload_text = _canonical(payload)
    payload_hash = hashlib.sha256(payload_text.encode("utf-8")).hexdigest()
    digest = _event_hash(
        event_id=event_id,
        client_order_id=client_order_id,
        event_type=event_type,
        from_status=from_status,
        to_status=to_status,
        broker_sequence=broker_sequence,
        payload_hash=payload_hash,
        prev_hash=prev_hash,
        created_at=created_at,
    )
    cursor.execute(
        db._sql(
            """INSERT INTO live_order_event
            (event_id,client_order_id,event_type,from_status,to_status,broker_sequence,
             payload,payload_hash,prev_hash,event_hash,created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)"""
        ),
        db._params(
            (
                event_id,
                client_order_id,
                event_type,
                from_status,
                to_status,
                broker_sequence,
                payload_text,
                payload_hash,
                prev_hash,
                digest,
                created_at,
            )
        ),
    )


def _begin(db: Database, cursor: Any) -> str:
    if db.dialect == "sqlite":
        cursor.execute("BEGIN IMMEDIATE")
        return ""
    return " FOR UPDATE"


def _transition_local(
    db: Database,
    client_order_id: str,
    target: OrderStatus,
    *,
    event_type: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    with db.connection() as connection:
        cursor = connection.cursor()
        try:
            lock = _begin(db, cursor)
            cursor.execute(
                db._sql(f"SELECT * FROM live_order WHERE client_order_id=?{lock}"),
                db._params((client_order_id,)),
            )
            current = _row(cursor)
            if not current:
                raise KeyError(f"live order not found: {client_order_id}")
            current_status = OrderStatus(str(current["status"]))
            assert_transition(current_status, target)
            if current_status == target:
                connection.commit()
                return current
            now = _utc_now().replace(tzinfo=None).isoformat(timespec="microseconds")
            cursor.execute(
                db._sql("UPDATE live_order SET status=?,updated_at=? WHERE client_order_id=?"),
                db._params((target.value, now, client_order_id)),
            )
            _append_event(
                db,
                cursor,
                event_id="lev_" + uuid.uuid4().hex,
                client_order_id=client_order_id,
                event_type=event_type,
                from_status=current_status.value,
                to_status=target.value,
                broker_sequence=None,
                payload=payload,
                created_at=now,
            )
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return db.one("SELECT * FROM live_order WHERE client_order_id=?", (client_order_id,)) or {}


def apply_broker_snapshot(
    db: Database,
    snapshot: BrokerOrderSnapshot,
    *,
    event_id: str | None = None,
    event_type: str = "broker_snapshot",
) -> dict[str, Any]:
    """Apply one monotonic broker snapshot and append an idempotent state event."""
    with db.connection() as connection:
        cursor = connection.cursor()
        try:
            lock = _begin(db, cursor)
            if event_id:
                cursor.execute(
                    db._sql("SELECT client_order_id FROM live_order_event WHERE event_id=?"),
                    db._params((event_id,)),
                )
                duplicate = _row(cursor)
                if duplicate:
                    if str(duplicate["client_order_id"]) != snapshot.client_order_id:
                        raise ValueError("broker event_id was reused for another order")
                    connection.commit()
                    return (
                        db.one(
                            "SELECT * FROM live_order WHERE client_order_id=?",
                            (snapshot.client_order_id,),
                        )
                        or {}
                    )
            cursor.execute(
                db._sql(f"SELECT * FROM live_order WHERE client_order_id=?{lock}"),
                db._params((snapshot.client_order_id,)),
            )
            current = _row(cursor)
            if not current:
                raise KeyError(f"live order not found: {snapshot.client_order_id}")
            if int(current["quantity"]) != snapshot.requested_quantity:
                raise ValueError("broker requested quantity does not match persisted order")
            current_sequence = int(current["last_broker_sequence"])
            current_status = OrderStatus(str(current["status"]))
            if snapshot.sequence < current_sequence:
                connection.commit()
                return current
            if snapshot.sequence == current_sequence and current_sequence > 0:
                same = (
                    current_status == snapshot.status
                    and int(current["filled_quantity"]) == snapshot.filled_quantity
                )
                if not same:
                    raise ValueError("conflicting broker snapshot at the same sequence")
                connection.commit()
                return current
            assert_transition(current_status, snapshot.status)
            now = _utc_now().replace(tzinfo=None).isoformat(timespec="microseconds")
            cursor.execute(
                db._sql(
                    """UPDATE live_order SET broker_order_id=?,filled_quantity=?,
                    average_fill_price=?,status=?,last_broker_sequence=?,updated_at=?
                    WHERE client_order_id=?"""
                ),
                db._params(
                    (
                        snapshot.broker_order_id,
                        snapshot.filled_quantity,
                        (
                            str(snapshot.average_fill_price)
                            if snapshot.average_fill_price is not None
                            else None
                        ),
                        snapshot.status.value,
                        snapshot.sequence,
                        now,
                        snapshot.client_order_id,
                    )
                ),
            )
            _append_event(
                db,
                cursor,
                event_id=event_id or "lev_" + uuid.uuid4().hex,
                client_order_id=snapshot.client_order_id,
                event_type=event_type,
                from_status=current_status.value,
                to_status=snapshot.status.value,
                broker_sequence=snapshot.sequence,
                payload=snapshot.model_dump(mode="json"),
                created_at=now,
            )
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return (
        db.one("SELECT * FROM live_order WHERE client_order_id=?", (snapshot.client_order_id,))
        or {}
    )


def _context(db: Database, decision: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    report = db.one(
        "SELECT * FROM agent_daily_report WHERE trade_date=?",
        (str(decision["trade_date"]),),
    )
    if not report or report["status"] != "published" or not report.get("confirmed_by"):
        raise PermissionError("a published, named-reviewer daily report is required")
    stats = (
        json.loads(str(report["stats"])) if isinstance(report["stats"], str) else report["stats"]
    )
    if stats.get("report_type") != "rebalance":
        raise PermissionError("live orders are allowed only from a rebalance report")
    snapshot = db.one(
        """SELECT meta FROM agent_funnel_snapshot
        WHERE trade_date=? AND layer='portfolio' AND symbol=?""",
        (str(decision["trade_date"]), str(decision["symbol"])),
    )
    if not snapshot:
        raise PermissionError("decision has no approved portfolio target")
    meta = (
        json.loads(str(snapshot["meta"])) if isinstance(snapshot["meta"], str) else snapshot["meta"]
    )
    return report, meta


def _current_quote(
    settings: Settings,
    adapter: BrokerAdapter,
    *,
    symbol: str,
    limit_price: Decimal,
    now: datetime,
) -> BrokerQuoteSnapshot:
    quote = adapter.get_quote(symbol)
    if quote.symbol != symbol:
        raise BrokerError("broker returned a quote for a different symbol")
    quote_age = (now - quote.broker_timestamp.astimezone(UTC)).total_seconds()
    if quote_age < -2 or quote_age > settings.broker_quote_max_age_seconds:
        raise PermissionError("broker quote snapshot is stale")
    if quote.trading_date != now.astimezone(ZoneInfo(settings.timezone)).date():
        raise PermissionError("broker quote is not for the current trading date")
    if quote.market_phase != MarketPhase.CONTINUOUS:
        raise PermissionError("broker market is not in continuous trading")
    if quote.halted or quote.is_st:
        raise PermissionError("broker quote marks the security as halted or ST")
    if not quote.lower_limit <= limit_price <= quote.upper_limit:
        raise PermissionError("limit price is outside the exchange price limits")
    deviation = abs(limit_price / quote.last_price - Decimal("1"))
    if deviation > Decimal(str(settings.max_live_limit_deviation)):
        raise PermissionError("limit price exceeds the configured live-price collar")
    return quote


def _current_account(
    settings: Settings,
    adapter: BrokerAdapter,
    *,
    account_id: str,
    now: datetime,
) -> BrokerAccountSnapshot:
    account = adapter.get_account(account_id)
    if account.account_id != account_id:
        raise BrokerError("broker returned a different account")
    account_age = (now - account.broker_timestamp.astimezone(UTC)).total_seconds()
    if account_age < -5 or account_age > settings.broker_account_max_age_seconds:
        raise PermissionError("broker account snapshot is stale")
    return account


def _risk_metrics(
    account: BrokerAccountSnapshot,
    account_orders: list[dict[str, Any]],
    *,
    notional: Decimal,
    today: date,
    include_new_order: bool,
) -> dict[str, Decimal | int]:
    today_orders = [
        order for order in account_orders if _created_at_utc_date(order["created_at"]) == today
    ]
    open_statuses = {
        OrderStatus.CREATED.value,
        OrderStatus.SUBMITTING.value,
        OrderStatus.ACCEPTED.value,
        OrderStatus.PARTIALLY_FILLED.value,
        OrderStatus.CANCEL_PENDING.value,
        OrderStatus.UNKNOWN.value,
    }
    internal_open_orders = [
        order for order in account_orders if str(order["status"]) in open_statuses
    ]
    internal_open_notional = sum(
        (
            Decimal(str(order["limit_price"])) * int(order["quantity"])
            for order in internal_open_orders
        ),
        Decimal("0"),
    )
    internal_today_turnover = sum(
        (Decimal(str(order["limit_price"])) * int(order["quantity"]) for order in today_orders),
        Decimal("0"),
    )
    increment = 1 if include_new_order else 0
    notional_increment = notional if include_new_order else Decimal("0")
    projected_open_notional = (
        max(account.open_order_notional, internal_open_notional) + notional_increment
    )
    return {
        "daily_loss": max(Decimal("0"), Decimal("1") - account.equity / account.day_start_equity),
        "projected_open_orders": max(account.open_order_count, len(internal_open_orders))
        + increment,
        "projected_daily_orders": max(account.today_order_count, len(today_orders)) + increment,
        "projected_daily_turnover": max(account.today_turnover_notional, internal_today_turnover)
        + notional_increment,
        "projected_gross_exposure": sum(
            (position.market_value for position in account.positions), Decimal("0")
        )
        + projected_open_notional,
    }


def _enforce_account_risk(
    settings: Settings,
    account: BrokerAccountSnapshot,
    *,
    side: OrderSide,
    notional: Decimal,
    metrics: dict[str, Decimal | int],
) -> None:
    if side == OrderSide.BUY and Decimal(str(metrics["daily_loss"])) >= Decimal(
        str(settings.max_live_daily_loss)
    ):
        raise PermissionError("account daily loss limit blocks new exposure")
    if side == OrderSide.BUY and notional > account.buying_power:
        raise PermissionError("insufficient broker buying power")
    if int(metrics["projected_open_orders"]) > settings.max_live_open_orders:
        raise PermissionError("open-order limit is exhausted")
    if int(metrics["projected_daily_orders"]) > settings.max_live_daily_orders:
        raise PermissionError("daily order-count limit is exhausted")
    if Decimal(str(metrics["projected_daily_turnover"])) / account.equity > Decimal(
        str(settings.max_live_daily_turnover)
    ):
        raise PermissionError("daily turnover limit is exhausted")
    if side == OrderSide.BUY and Decimal(
        str(metrics["projected_gross_exposure"])
    ) / account.equity > Decimal(str(settings.max_live_gross_exposure)):
        raise PermissionError("post-trade gross exposure exceeds the configured limit")


def _industry_exposure_after_order(
    db: Database,
    account: BrokerAccountSnapshot,
    *,
    symbol: str,
    side: OrderSide,
    notional: Decimal,
) -> Decimal:
    target_row = db.one(
        "SELECT industry FROM sys_daily_price_qfq WHERE symbol=? ORDER BY trade_date DESC LIMIT 1",
        (symbol,),
    )
    if not target_row or not str(target_row["industry"]).strip():
        raise PermissionError("target security industry metadata is missing")
    target_industry = str(target_row["industry"])
    exposure = Decimal("0")
    for position in account.positions:
        row = db.one(
            "SELECT industry FROM sys_daily_price_qfq WHERE symbol=? ORDER BY trade_date DESC LIMIT 1",
            (position.symbol,),
        )
        if not row or not str(row["industry"]).strip():
            raise PermissionError(f"industry metadata missing for held symbol {position.symbol}")
        if str(row["industry"]) == target_industry:
            exposure += position.market_value
    return exposure + notional if side == OrderSide.BUY else max(exposure - notional, Decimal("0"))


def prepare_live_order(
    db: Database,
    settings: Settings,
    adapter: BrokerAdapter,
    *,
    source_decision_id: str,
    account_id: str,
    limit_price: Decimal,
    initiated_by: str,
    trace_id: str,
) -> dict[str, Any]:
    """Create one capital-scope-bound order from an approved portfolio target."""
    if settings.mode != "live" or not settings.allow_live_trading:
        raise PermissionError("live trading mode is not explicitly enabled")
    if KillSwitch(settings.kill_switch_path).engaged:
        raise PermissionError("kill switch is engaged")
    if adapter.name != settings.broker_adapter_name or adapter.code_hash != (
        settings.broker_adapter_code_hash or ""
    ):
        raise PermissionError("runtime broker adapter does not match the audited configuration")
    existing = db.one("SELECT * FROM live_order WHERE source_decision_id=?", (source_decision_id,))
    if existing:
        return existing
    capital = _execution_authorization(settings, db)
    if not capital["operational_ready"]:
        raise PermissionError("operational readiness gate is closed")
    if not capital["capital_ready"]:
        raise PermissionError("capital evidence gate is closed")
    decision = db.one(
        "SELECT * FROM agent_decision_archive WHERE decision_id=?", (source_decision_id,)
    )
    if not decision or decision["rating"] != "A":
        raise PermissionError("live order requires an archived A-rated decision")
    report, risk_context = _context(db, decision)
    confirmed_at = datetime.fromisoformat(str(report["confirmed_at"]).replace("Z", "+00:00"))
    if confirmed_at.tzinfo is None:
        confirmed_at = confirmed_at.replace(tzinfo=UTC)
    report_age = (_utc_now() - confirmed_at.astimezone(UTC)).total_seconds()
    if report_age < 0 or report_age > settings.max_live_report_age_hours * 3_600:
        raise PermissionError("published rebalance report is stale")
    approval = db.one(
        "SELECT * FROM trade_approval WHERE source_decision_id=?", (source_decision_id,)
    )
    if not approval:
        raise PermissionError("independent pre-trade approval is required")
    approved_at = datetime.fromisoformat(str(approval["approved_at"]).replace("Z", "+00:00"))
    if approved_at.tzinfo is None:
        approved_at = approved_at.replace(tzinfo=UTC)
    approved_at = approved_at.astimezone(UTC)
    if approved_at < confirmed_at.astimezone(UTC) or approved_at > _utc_now():
        raise PermissionError("trade approval is outside the current published-report window")
    initiator = initiated_by.strip()
    if not initiator or initiator == str(approval["approved_by"]).strip():
        raise PermissionError("trade initiator and approver must be different named people")
    target_weight = float(risk_context.get("weight") or 0)
    if not 0 < target_weight <= settings.max_symbol_weight:
        raise PermissionError("portfolio target weight violates the configured symbol limit")
    intent = TradeIntent(
        symbol=str(decision["symbol"]),
        direction="buy",
        weight=target_weight,
        reason=str(decision["verdict_reason"]),
        source_decision_id=source_decision_id,
    )
    passed, reasons = pre_trade_check(
        intent,
        risk_context,
        min_20d_amount=settings.min_20d_amount,
    )
    if not passed:
        raise PermissionError("pre-trade risk veto: " + "; ".join(reasons))
    decision_reference_price = Decimal(str(risk_context.get("close") or 0))
    if decision_reference_price <= 0 or limit_price <= 0:
        raise ValueError("positive decision reference and limit prices are required")
    risk_now = _utc_now()
    quote = _current_quote(
        settings,
        adapter,
        symbol=intent.symbol,
        limit_price=limit_price,
        now=risk_now,
    )
    reference_price = quote.last_price
    account = _current_account(
        settings,
        adapter,
        account_id=account_id,
        now=risk_now,
    )
    current_position = next(
        (position for position in account.positions if position.symbol == intent.symbol), None
    )
    current_quantity = current_position.quantity if current_position else 0
    target_quantity = int(
        (
            account.equity * Decimal(str(intent.weight)) / limit_price / Decimal("100")
        ).to_integral_value(rounding=ROUND_FLOOR)
        * 100
    )
    delta = target_quantity - current_quantity
    if delta == 0:
        raise RuntimeError("broker account already matches the approved target quantity")
    side = OrderSide.BUY if delta > 0 else OrderSide.SELL
    quantity = abs(delta)
    notional = Decimal(quantity) * limit_price
    industry_exposure = _industry_exposure_after_order(
        db,
        account,
        symbol=intent.symbol,
        side=side,
        notional=notional,
    )
    if side == OrderSide.BUY and industry_exposure / account.equity > Decimal(
        str(settings.max_industry_weight)
    ):
        raise PermissionError("post-trade industry exposure exceeds the configured limit")
    client_order_id = "live_" + uuid.uuid4().hex
    now = _utc_now().replace(tzinfo=None).isoformat(timespec="microseconds")
    with db.connection() as connection:
        cursor = connection.cursor()
        try:
            lock = _begin(db, cursor)
            cursor.execute(
                db._sql(
                    "SELECT evidence_hash FROM capital_gate_evidence "
                    f"ORDER BY created_at DESC,evidence_id DESC LIMIT 1{lock}"
                )
            )
            head = _row(cursor)
            current_head = str(head["evidence_hash"]) if head else ZERO_HASH
            if current_head != capital["capital_evidence_head"]:
                raise PermissionError("capital evidence changed while preparing the order")
            cursor.execute(
                db._sql("SELECT * FROM live_order WHERE source_decision_id=?" + lock),
                db._params((source_decision_id,)),
            )
            duplicate = _row(cursor)
            if duplicate:
                connection.commit()
                return duplicate
            cursor.execute(
                db._sql(
                    "SELECT * FROM live_order WHERE account_id=? "
                    f"ORDER BY created_at,client_order_id{lock}"
                ),
                db._params((account_id,)),
            )
            account_orders = _rows(cursor)
            risk_metrics = _risk_metrics(
                account,
                account_orders,
                notional=notional,
                today=risk_now.astimezone(UTC).date(),
                include_new_order=True,
            )
            _enforce_account_risk(
                settings,
                account,
                side=side,
                notional=notional,
                metrics=risk_metrics,
            )
            cursor.execute(
                db._sql(
                    """INSERT INTO live_order
                    (client_order_id,broker_order_id,account_id,source_decision_id,report_id,
                     trace_id,symbol,side,order_type,quantity,limit_price,filled_quantity,
                     average_fill_price,status,last_broker_sequence,capital_scope_hash,
                     capital_evidence_head,initiated_by,approved_by,adapter_name,
                     adapter_code_hash,created_at,updated_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"""
                ),
                db._params(
                    (
                        client_order_id,
                        None,
                        account_id,
                        source_decision_id,
                        report["report_id"],
                        trace_id,
                        intent.symbol,
                        side.value,
                        "limit",
                        quantity,
                        str(limit_price),
                        0,
                        None,
                        OrderStatus.CREATED.value,
                        0,
                        capital["capital_scope_hash"],
                        current_head,
                        initiator,
                        approval["approved_by"],
                        adapter.name,
                        adapter.code_hash,
                        now,
                        now,
                    )
                ),
            )
            _append_event(
                db,
                cursor,
                event_id="lev_" + uuid.uuid4().hex,
                client_order_id=client_order_id,
                event_type="authorized",
                from_status=OrderStatus.CREATED.value,
                to_status=OrderStatus.CREATED.value,
                broker_sequence=None,
                payload={
                    "capital_scope_hash": capital["capital_scope_hash"],
                    "capital_evidence_head": current_head,
                    "account_sequence": account.sequence,
                    "account_timestamp": account.broker_timestamp.isoformat(),
                    "quote_sequence": quote.sequence,
                    "quote_timestamp": quote.broker_timestamp.isoformat(),
                    "quote_market_phase": quote.market_phase.value,
                    "exchange_lower_limit": str(quote.lower_limit),
                    "exchange_upper_limit": str(quote.upper_limit),
                    "target_weight": intent.weight,
                    "reference_price": str(reference_price),
                    "decision_reference_price": str(decision_reference_price),
                    "daily_loss": str(risk_metrics["daily_loss"]),
                    "projected_open_orders": risk_metrics["projected_open_orders"],
                    "projected_daily_orders": risk_metrics["projected_daily_orders"],
                    "projected_daily_turnover": str(risk_metrics["projected_daily_turnover"]),
                    "projected_gross_exposure": str(risk_metrics["projected_gross_exposure"]),
                    "industry_exposure_after": str(industry_exposure),
                },
                created_at=now,
            )
            connection.commit()
        except Exception:
            connection.rollback()
            raise
    return db.one("SELECT * FROM live_order WHERE client_order_id=?", (client_order_id,)) or {}


def _request_from_row(row: dict[str, Any]) -> LiveOrderRequest:
    return LiveOrderRequest(
        client_order_id=row["client_order_id"],
        account_id=row["account_id"],
        symbol=row["symbol"],
        side=row["side"],
        order_type=row["order_type"],
        quantity=int(row["quantity"]),
        limit_price=Decimal(str(row["limit_price"])),
        source_decision_id=row["source_decision_id"],
        capital_scope_hash=row["capital_scope_hash"],
        submitted_at=_utc_now(),
    )


def _revalidate_prepared_order(
    db: Database,
    settings: Settings,
    adapter: BrokerAdapter,
    row: dict[str, Any],
) -> None:
    """Recheck every mutable market/account condition immediately before network submission."""
    now = _utc_now()
    decision = db.one(
        "SELECT * FROM agent_decision_archive WHERE decision_id=?",
        (str(row["source_decision_id"]),),
    )
    if not decision or decision["rating"] != "A":
        raise PermissionError("prepared order decision is no longer eligible")
    report, risk_context = _context(db, decision)
    if str(report["report_id"]) != str(row["report_id"]):
        raise PermissionError("prepared order report binding changed")
    confirmed_at = datetime.fromisoformat(str(report["confirmed_at"]).replace("Z", "+00:00"))
    if confirmed_at.tzinfo is None:
        confirmed_at = confirmed_at.replace(tzinfo=UTC)
    report_age = (now - confirmed_at.astimezone(UTC)).total_seconds()
    if report_age < 0 or report_age > settings.max_live_report_age_hours * 3_600:
        raise PermissionError("published rebalance report is stale before submission")
    approval = db.one(
        "SELECT * FROM trade_approval WHERE source_decision_id=?",
        (str(row["source_decision_id"]),),
    )
    if not approval or str(approval["approved_by"]) != str(row["approved_by"]):
        raise PermissionError("prepared order approval binding changed")
    approved_at = datetime.fromisoformat(str(approval["approved_at"]).replace("Z", "+00:00"))
    if approved_at.tzinfo is None:
        approved_at = approved_at.replace(tzinfo=UTC)
    if not confirmed_at.astimezone(UTC) <= approved_at.astimezone(UTC) <= now:
        raise PermissionError("prepared order approval is outside the report window")
    target_weight = float(risk_context.get("weight") or 0)
    if not 0 < target_weight <= settings.max_symbol_weight:
        raise PermissionError("prepared portfolio target violates the symbol limit")
    intent = TradeIntent(
        symbol=str(row["symbol"]),
        direction="buy",
        weight=target_weight,
        reason=str(decision["verdict_reason"]),
        source_decision_id=str(row["source_decision_id"]),
    )
    passed, reasons = pre_trade_check(
        intent,
        risk_context,
        min_20d_amount=settings.min_20d_amount,
    )
    if not passed:
        raise PermissionError("pre-submit risk veto: " + "; ".join(reasons))
    limit_price = Decimal(str(row["limit_price"]))
    _current_quote(
        settings,
        adapter,
        symbol=intent.symbol,
        limit_price=limit_price,
        now=now,
    )
    account = _current_account(
        settings,
        adapter,
        account_id=str(row["account_id"]),
        now=now,
    )
    current_position = next(
        (position for position in account.positions if position.symbol == intent.symbol), None
    )
    current_quantity = current_position.quantity if current_position else 0
    target_quantity = int(
        (
            account.equity * Decimal(str(intent.weight)) / limit_price / Decimal("100")
        ).to_integral_value(rounding=ROUND_FLOOR)
        * 100
    )
    delta = target_quantity - current_quantity
    if delta == 0:
        raise PermissionError("account already matches the prepared target")
    expected_side = OrderSide.BUY if delta > 0 else OrderSide.SELL
    if expected_side.value != str(row["side"]) or abs(delta) != int(row["quantity"]):
        raise PermissionError("prepared order no longer matches the live account target")
    notional = Decimal(int(row["quantity"])) * limit_price
    metrics = _risk_metrics(
        account,
        db.query(
            "SELECT * FROM live_order WHERE account_id=? ORDER BY created_at,client_order_id",
            (str(row["account_id"]),),
        ),
        notional=notional,
        today=now.astimezone(UTC).date(),
        include_new_order=False,
    )
    _enforce_account_risk(
        settings,
        account,
        side=expected_side,
        notional=notional,
        metrics=metrics,
    )
    industry_exposure = _industry_exposure_after_order(
        db,
        account,
        symbol=intent.symbol,
        side=expected_side,
        notional=notional,
    )
    if expected_side == OrderSide.BUY and industry_exposure / account.equity > Decimal(
        str(settings.max_industry_weight)
    ):
        raise PermissionError("pre-submit industry exposure exceeds the configured limit")


def submit_live_order(
    db: Database,
    settings: Settings,
    adapter: BrokerAdapter,
    *,
    source_decision_id: str,
    account_id: str,
    limit_price: Decimal,
    initiated_by: str,
    trace_id: str,
) -> dict[str, Any]:
    row = prepare_live_order(
        db,
        settings,
        adapter,
        source_decision_id=source_decision_id,
        account_id=account_id,
        limit_price=limit_price,
        initiated_by=initiated_by,
        trace_id=trace_id,
    )
    status = OrderStatus(str(row["status"]))
    if status in TERMINAL_STATUSES or status in {
        OrderStatus.ACCEPTED,
        OrderStatus.PARTIALLY_FILLED,
        OrderStatus.CANCEL_PENDING,
    }:
        return row
    if status in {OrderStatus.SUBMITTING, OrderStatus.UNKNOWN}:
        snapshot = adapter.get_order(str(row["client_order_id"]))
        return apply_broker_snapshot(db, snapshot, event_type="submission_recovery")
    current_capital = _execution_authorization(settings, db)
    if (
        not current_capital["operational_ready"]
        or not current_capital["capital_ready"]
        or current_capital["capital_scope_hash"] != row["capital_scope_hash"]
        or current_capital["capital_evidence_head"] != row["capital_evidence_head"]
    ):
        return _transition_local(
            db,
            str(row["client_order_id"]),
            OrderStatus.REJECTED,
            event_type="authorization_expired",
            payload={"reason": "capital evidence changed before broker submission"},
        )
    if KillSwitch(settings.kill_switch_path).engaged:
        return _transition_local(
            db,
            str(row["client_order_id"]),
            OrderStatus.REJECTED,
            event_type="kill_switch_veto",
            payload={"reason": "kill switch engaged before broker submission"},
        )
    try:
        _revalidate_prepared_order(db, settings, adapter, row)
    except (PermissionError, RuntimeError, ValueError) as exc:
        return _transition_local(
            db,
            str(row["client_order_id"]),
            OrderStatus.REJECTED,
            event_type="pre_submit_risk_veto",
            payload={"error_type": type(exc).__name__, "message": str(exc)},
        )
    final_capital = _execution_authorization(settings, db)
    if (
        not final_capital["operational_ready"]
        or not final_capital["capital_ready"]
        or final_capital["capital_scope_hash"] != row["capital_scope_hash"]
        or final_capital["capital_evidence_head"] != row["capital_evidence_head"]
        or KillSwitch(settings.kill_switch_path).engaged
    ):
        return _transition_local(
            db,
            str(row["client_order_id"]),
            OrderStatus.REJECTED,
            event_type="final_authorization_veto",
            payload={"reason": "authorization or kill switch changed during pre-submit checks"},
        )
    row = _transition_local(
        db,
        str(row["client_order_id"]),
        OrderStatus.SUBMITTING,
        event_type="submitting",
        payload={"adapter": adapter.name},
    )
    request = _request_from_row(row)
    try:
        snapshot = adapter.submit_order(request)
    except (BrokerRejectedError, BrokerAuthenticationError) as exc:
        return _transition_local(
            db,
            request.client_order_id,
            OrderStatus.REJECTED,
            event_type="broker_rejected",
            payload={"error_type": type(exc).__name__, "message": str(exc)},
        )
    except (BrokerUncertainStateError, BrokerError) as exc:
        _transition_local(
            db,
            request.client_order_id,
            OrderStatus.UNKNOWN,
            event_type="broker_state_unknown",
            payload={"error_type": type(exc).__name__, "message": str(exc)},
        )
        raise
    result = apply_broker_snapshot(db, snapshot, event_type="broker_submit_response")
    TraceLogger(db).log(
        trace_id=trace_id,
        agent_name="live_execution_coordinator",
        event_type="live_order",
        status=str(result["status"]),
        inputs={
            "client_order_id": request.client_order_id,
            "source_decision_id": request.source_decision_id,
            "capital_scope_hash": request.capital_scope_hash,
        },
        outputs={
            "broker_order_id": result.get("broker_order_id"),
            "status": result["status"],
        },
    )
    return result


def cancel_live_order(
    db: Database,
    settings: Settings,
    adapter: BrokerAdapter,
    client_order_id: str,
    *,
    requested_by: str,
) -> dict[str, Any]:
    """Cancel remains available during a kill switch; it never creates exposure."""
    if settings.mode != "live":
        raise PermissionError("live cancellation requires live mode")
    if adapter.name != settings.broker_adapter_name or adapter.code_hash != (
        settings.broker_adapter_code_hash or ""
    ):
        raise PermissionError("runtime broker adapter does not match audited configuration")
    operator = requested_by.strip()
    if not operator:
        raise PermissionError("live cancellation requires a named operator")
    row = db.one("SELECT * FROM live_order WHERE client_order_id=?", (client_order_id,))
    if not row:
        raise KeyError(f"live order not found: {client_order_id}")
    status = OrderStatus(str(row["status"]))
    if status in TERMINAL_STATUSES:
        return row
    if status != OrderStatus.CANCEL_PENDING:
        _transition_local(
            db,
            client_order_id,
            OrderStatus.CANCEL_PENDING,
            event_type="cancel_requested",
            payload={
                "kill_switch_engaged": KillSwitch(settings.kill_switch_path).engaged,
                "requested_by": operator,
            },
        )
    snapshot = adapter.cancel_order(client_order_id)
    return apply_broker_snapshot(db, snapshot, event_type="broker_cancel_response")


def process_broker_webhook(
    db: Database,
    adapter: BrokerAdapter,
    headers: dict[str, str],
    body: bytes,
) -> dict[str, Any]:
    event = adapter.verify_webhook(headers, body)
    return apply_broker_snapshot(
        db,
        event.snapshot,
        event_id=event.event_id,
        event_type="broker_webhook",
    )


def recover_live_orders(db: Database, adapter: BrokerAdapter) -> list[dict[str, Any]]:
    rows = db.query(
        """SELECT * FROM live_order
        WHERE status IN ('submitting','accepted','partially_filled','cancel_pending','unknown')
        ORDER BY updated_at,client_order_id"""
    )
    recovered: list[dict[str, Any]] = []
    for row in rows:
        snapshot = adapter.get_order(str(row["client_order_id"]))
        recovered.append(apply_broker_snapshot(db, snapshot, event_type="startup_reconciliation"))
    return recovered


def verify_live_order_ledger(db: Database) -> tuple[bool, list[str]]:
    errors: list[str] = []
    orders = {
        str(order["client_order_id"]): order
        for order in db.query("SELECT * FROM live_order ORDER BY created_at,client_order_id")
    }
    latest_by_order: dict[str, dict[str, Any]] = {}
    previous = ZERO_HASH
    for event in db.query("SELECT * FROM live_order_event ORDER BY id"):
        client_order_id = str(event["client_order_id"])
        if client_order_id not in orders:
            errors.append(f"{client_order_id}: event references a missing order")
            break
        payload_text = str(event["payload"])
        payload_hash = hashlib.sha256(payload_text.encode("utf-8")).hexdigest()
        expected = _event_hash(
            event_id=str(event["event_id"]),
            client_order_id=client_order_id,
            event_type=str(event["event_type"]),
            from_status=str(event["from_status"]),
            to_status=str(event["to_status"]),
            broker_sequence=(
                int(event["broker_sequence"]) if event["broker_sequence"] is not None else None
            ),
            payload_hash=payload_hash,
            prev_hash=previous,
            created_at=(
                event["created_at"].isoformat(timespec="microseconds")
                if isinstance(event["created_at"], datetime)
                else str(event["created_at"])
            ),
        )
        if payload_hash != str(event["payload_hash"]):
            errors.append(f"{client_order_id}: payload hash mismatch")
            break
        if previous != str(event["prev_hash"]) or expected != str(event["event_hash"]):
            errors.append(f"{client_order_id}: global event chain mismatch")
            break
        previous = expected
        latest_by_order[client_order_id] = event
    for client_order_id, order in orders.items():
        latest = latest_by_order.get(client_order_id)
        if latest is None:
            errors.append(f"{client_order_id}: missing event history")
        elif str(latest["to_status"]) != str(order["status"]):
            errors.append(f"{client_order_id}: order state does not match final event")
    return not errors, errors
