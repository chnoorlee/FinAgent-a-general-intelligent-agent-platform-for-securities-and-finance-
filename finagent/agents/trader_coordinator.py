from __future__ import annotations

import math
import uuid
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field

from finagent.db import Database
from finagent.harness.trace import TraceLogger


class TradeIntent(BaseModel):
    symbol: str = Field(pattern=r"^\d{6}$")
    direction: str = Field(pattern=r"^(buy|sell)$")
    weight: float = Field(gt=0, le=0.05)
    reason: str
    source_decision_id: str


def intent_from_decision(decision: dict[str, Any], weight: float) -> TradeIntent:
    """Convert one A-rated investment-committee decision into a bounded trade intent."""
    if decision["rating"] != "A":
        raise ValueError("only A-rated decisions can become TradeIntent")
    return TradeIntent(
        symbol=decision["symbol"],
        direction="buy",
        weight=weight,
        reason=decision["verdict_reason"],
        source_decision_id=decision["decision_id"],
    )


def pre_trade_check(
    intent: TradeIntent,
    risk_context: dict[str, Any],
    *,
    min_20d_amount: float = 50_000_000,
) -> tuple[bool, list[str]]:
    """Apply non-bypassable status, event, and liquidity vetoes before mock execution."""
    reasons: list[str] = []
    if risk_context.get("major_negative"):
        reasons.append("重大负面事件风控否决")
    if risk_context.get("halted"):
        reasons.append("停牌风控否决")
    if risk_context.get("is_st"):
        reasons.append("ST风控否决")
    if float(risk_context.get("amount_20d") or 0) < min_20d_amount:
        reasons.append("流动性风控否决")
    return not reasons, reasons


def approve_trade(db: Database, source_decision_id: str, operator: str) -> dict[str, Any]:
    """Persist the named second HITL approval idempotently for one source decision."""
    if not operator.strip():
        raise ValueError("trade approval requires a named operator")
    existing = db.one(
        "SELECT * FROM trade_approval WHERE source_decision_id=?", (source_decision_id,)
    )
    if existing:
        return existing
    approved_at = datetime.now(UTC).isoformat()
    db.execute(
        "INSERT INTO trade_approval(source_decision_id,approved_by,approved_at) VALUES (?,?,?)",
        (source_decision_id, operator.strip(), approved_at),
    )
    return (
        db.one("SELECT * FROM trade_approval WHERE source_decision_id=?", (source_decision_id,))
        or {}
    )


def place_order_mock(
    db: Database,
    *,
    trace_id: str,
    intent: TradeIntent,
    price: float,
    account_id: str = "demo",
) -> dict[str, Any]:
    """Atomically fill an approved mock order and update cash and A-share board-lot position."""
    if price <= 0:
        raise ValueError("order price must be positive")

    def fetch_one(cursor: Any, sql: str, params: tuple[Any, ...]) -> dict[str, Any] | None:
        cursor.execute(db._sql(sql), db._params(params))
        row = cursor.fetchone()
        return dict(row) if row is not None else None

    with db.connection() as connection:
        cursor = connection.cursor()
        try:
            if db.dialect == "sqlite":
                cursor.execute("BEGIN IMMEDIATE")
            approval = fetch_one(
                cursor,
                "SELECT * FROM trade_approval WHERE source_decision_id=?",
                (intent.source_decision_id,),
            )
            if not approval:
                raise PermissionError("pre-trade HITL approval is required")
            existing = fetch_one(
                cursor,
                "SELECT * FROM paper_order WHERE source_decision_id=?",
                (intent.source_decision_id,),
            )
            if existing:
                connection.commit()
                return existing
            lock = " FOR UPDATE" if db.dialect == "mysql" else ""
            account = fetch_one(
                cursor,
                f"SELECT * FROM paper_account WHERE account_id=?{lock}",
                (account_id,),
            )
            if not account:
                raise RuntimeError(f"paper account not found: {account_id}")
            position = fetch_one(
                cursor,
                f"SELECT * FROM paper_position WHERE account_id=? AND symbol=?{lock}",
                (account_id, intent.symbol),
            )
            notional = float(account["equity"]) * intent.weight
            quantity = math.floor(notional / price / 100) * 100
            if quantity <= 0:
                raise RuntimeError("calculated A-share board-lot quantity is zero")
            cost = quantity * price
            old_qty = int(position["quantity"]) if position else 0
            old_price = float(position["avg_price"]) if position else 0.0
            cash = float(account["cash"])
            if intent.direction == "buy":
                if cost > cash:
                    raise RuntimeError("insufficient paper cash")
                new_qty = old_qty + quantity
                avg_price = (old_qty * old_price + quantity * price) / new_qty
                new_cash = cash - cost
            else:
                if quantity > old_qty:
                    raise RuntimeError("insufficient paper position")
                new_qty = old_qty - quantity
                avg_price = old_price
                new_cash = cash + cost

            order_id = "ord_" + uuid.uuid4().hex[:16]
            now = datetime.now(UTC).isoformat()
            cursor.execute(
                db._sql(
                    """INSERT INTO paper_order
                    (order_id,account_id,trace_id,symbol,side,quantity,price,status,created_at,
                     source_decision_id)
                    VALUES (?,?,?,?,?,?,?,?,?,?)"""
                ),
                db._params(
                    (
                        order_id,
                        account_id,
                        trace_id,
                        intent.symbol,
                        intent.direction,
                        quantity,
                        price,
                        "filled_mock",
                        now,
                        intent.source_decision_id,
                    )
                ),
            )
            if position and new_qty:
                cursor.execute(
                    db._sql(
                        "UPDATE paper_position SET quantity=?,avg_price=? "
                        "WHERE account_id=? AND symbol=?"
                    ),
                    db._params((new_qty, avg_price, account_id, intent.symbol)),
                )
            elif position:
                cursor.execute(
                    db._sql("DELETE FROM paper_position WHERE account_id=? AND symbol=?"),
                    db._params((account_id, intent.symbol)),
                )
            else:
                cursor.execute(
                    db._sql(
                        "INSERT INTO paper_position(account_id,symbol,quantity,avg_price) "
                        "VALUES (?,?,?,?)"
                    ),
                    db._params((account_id, intent.symbol, new_qty, avg_price)),
                )
            cursor.execute(
                db._sql("UPDATE paper_account SET cash=?,updated_at=? WHERE account_id=?"),
                db._params((new_cash, now, account_id)),
            )
            connection.commit()
            return (
                fetch_one(cursor, "SELECT * FROM paper_order WHERE order_id=?", (order_id,)) or {}
            )
        except Exception:
            connection.rollback()
            raise


def get_account_snapshot(db: Database, account_id: str = "demo") -> dict[str, Any]:
    """Return the current mock account, positions, and filled-order ledger."""
    account = db.one("SELECT * FROM paper_account WHERE account_id=?", (account_id,))
    if not account:
        raise KeyError(f"paper account not found: {account_id}")
    return {
        "account": account,
        "positions": db.query(
            "SELECT * FROM paper_position WHERE account_id=? ORDER BY symbol", (account_id,)
        ),
        "orders": db.query(
            "SELECT * FROM paper_order WHERE account_id=? ORDER BY created_at,order_id",
            (account_id,),
        ),
    }


def coordinate_mock_trade(
    db: Database,
    *,
    trace_id: str,
    decision: dict[str, Any],
    risk_context: dict[str, Any],
    operator: str,
    price: float,
    account_id: str = "demo",
) -> dict[str, Any]:
    """Run intent mapping, pre-trade veto, HITL approval, mock fill, and audit as one event flow."""
    intent = intent_from_decision(decision, min(float(risk_context["weight"]), 0.05))
    passed, reasons = pre_trade_check(intent, risk_context)
    tracer = TraceLogger(db)
    if not passed:
        result = {"symbol": intent.symbol, "status": "veto", "reasons": reasons}
        tracer.log(
            trace_id=trace_id,
            agent_name="trader_coordinator",
            event_type="pre_trade",
            status="veto",
            inputs={"intent": intent.model_dump(), "risk_context": risk_context},
            outputs=result,
        )
        return result
    approval = approve_trade(db, intent.source_decision_id, operator)
    order = place_order_mock(
        db,
        trace_id=trace_id,
        intent=intent,
        price=price,
        account_id=account_id,
    )
    snapshot = get_account_snapshot(db, account_id)
    result = {
        "symbol": intent.symbol,
        "status": "filled_mock",
        "approval": approval,
        "order": order,
        "account": snapshot,
    }
    tracer.log(
        trace_id=trace_id,
        agent_name="trader_coordinator",
        event_type="trade",
        status="filled_mock",
        inputs={"intent": intent.model_dump(), "risk_context": risk_context},
        outputs=result,
    )
    return result
