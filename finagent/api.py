from __future__ import annotations

import uuid
from decimal import Decimal
from functools import lru_cache
from typing import Annotated

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from finagent.agents.trader_coordinator import approve_trade
from finagent.auth import Principal, authenticate_api_token
from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.db import Database
from finagent.execution.adapter import BrokerAuthenticationError, BrokerError
from finagent.execution.coordinator import (
    cancel_live_order,
    process_broker_webhook,
    submit_live_order,
    verify_live_order_ledger,
)
from finagent.execution.http_adapter import SignedHttpBrokerAdapter
from finagent.harness.budget import KillSwitch
from finagent.harness.trace import TraceLogger
from finagent.pipelines.daily import DailyPipeline
from finagent.readiness import runtime_readiness

app = FastAPI(title="FinAgent API", version="0.1.0")


class ReportConfirmation(BaseModel):
    operator: str = Field(min_length=1, max_length=191)


class LiveApprovalCommand(BaseModel):
    source_decision_id: str = Field(min_length=1, max_length=191)
    operator: str = Field(min_length=1, max_length=191)


class LiveSubmitCommand(BaseModel):
    source_decision_id: str = Field(min_length=1, max_length=191)
    account_id: str = Field(min_length=1, max_length=64)
    limit_price: Decimal = Field(gt=0, decimal_places=6)
    operator: str = Field(min_length=1, max_length=191)
    trace_id: str | None = Field(default=None, max_length=64)
    confirm_live: bool


class LiveCancelCommand(BaseModel):
    operator: str = Field(min_length=1, max_length=191)
    confirm_live: bool


class KillSwitchCommand(BaseModel):
    reason: str = Field(min_length=3, max_length=2_000)


@lru_cache
def runtime() -> tuple[Settings, Database, Repository]:
    settings = Settings.from_env()
    db = Database(settings.db_url)
    if db.dialect == "sqlite":
        db.init_schema()
    return settings, db, Repository(db)


def broker_adapter() -> SignedHttpBrokerAdapter:
    settings, _, _ = runtime()
    return SignedHttpBrokerAdapter(settings)


def require_auth(x_api_key: str | None = Header(default=None)) -> Principal:
    settings, _, _ = runtime()
    try:
        return authenticate_api_token(settings, x_api_key)
    except PermissionError as exc:
        raise HTTPException(status_code=401, detail="invalid API credentials") from exc


def require_roles(*roles: str):
    allowed = set(roles)

    def dependency(
        principal: Annotated[Principal, Depends(require_auth)],
    ) -> Principal:
        if not principal.has_any_role(allowed):
            raise HTTPException(status_code=403, detail="API role is not authorized")
        return principal

    return dependency


PipelinePrincipal = Annotated[Principal, Depends(require_roles("pipeline_operator"))]
ViewerPrincipal = Annotated[Principal, Depends(require_roles("viewer"))]
ReportReviewerPrincipal = Annotated[Principal, Depends(require_roles("report_reviewer"))]
RiskPrincipal = Annotated[Principal, Depends(require_roles("risk_operator"))]
AdminPrincipal = Annotated[Principal, Depends(require_roles("admin"))]
TradeApproverPrincipal = Annotated[Principal, Depends(require_roles("trade_approver"))]
TraderPrincipal = Annotated[Principal, Depends(require_roles("trader"))]
CancelPrincipal = Annotated[Principal, Depends(require_roles("trader", "risk_operator"))]
LiveViewerPrincipal = Annotated[
    Principal, Depends(require_roles("viewer", "trader", "risk_operator"))
]


def _require_identity(principal: Principal, claimed_operator: str) -> None:
    if principal.name != claimed_operator.strip():
        raise HTTPException(
            status_code=403,
            detail="operator must match the authenticated API principal",
        )


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/ready")
def ready(response: Response) -> dict[str, object]:
    settings, db, _ = runtime()
    result = runtime_readiness(settings, db)
    if not result["operational_ready"]:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return result


@app.post("/pipeline/daily")
def run_daily(
    principal: PipelinePrincipal,
    trade_date: str | None = None,
) -> dict[str, object]:
    settings, _, repo = runtime()
    state = DailyPipeline(repo, settings).run(trade_date)
    return {"trace_id": state["trace_id"], "report": state["report"]}


@app.get("/reports/latest")
def latest_report(principal: ViewerPrincipal) -> dict[str, object]:
    _, _, repo = runtime()
    report = repo.latest_report()
    if not report:
        raise HTTPException(status_code=404, detail="no report")
    return report


@app.post("/reports/{report_id}/confirm")
def confirm_report(
    report_id: str,
    confirmation: ReportConfirmation,
    principal: ReportReviewerPrincipal,
) -> dict[str, object]:
    _require_identity(principal, confirmation.operator)
    _, _, repo = runtime()
    try:
        report = repo.review_report(report_id, confirmation.operator, "publish")
    except KeyError:
        raise HTTPException(status_code=404, detail="report not found") from None
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return report


@app.post("/reports/{report_id}/reject")
def reject_report(
    report_id: str,
    confirmation: ReportConfirmation,
    principal: ReportReviewerPrincipal,
) -> dict[str, object]:
    _require_identity(principal, confirmation.operator)
    _, _, repo = runtime()
    try:
        return repo.review_report(report_id, confirmation.operator, "reject")
    except KeyError:
        raise HTTPException(status_code=404, detail="report not found") from None
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.get("/traces/{trace_id}")
def trace(
    trace_id: str,
    principal: ViewerPrincipal,
) -> list[dict[str, object]]:
    _, db, _ = runtime()
    return TraceLogger(db).replay(trace_id)


@app.post("/kill-switch/engage")
def engage_kill_switch(
    command: KillSwitchCommand,
    principal: RiskPrincipal,
) -> dict[str, bool]:
    settings, _, _ = runtime()
    KillSwitch(settings.kill_switch_path).engage(
        f"operator={principal.name}; reason={command.reason}"
    )
    return {"engaged": True}


@app.post("/kill-switch/clear")
def clear_kill_switch(principal: AdminPrincipal) -> dict[str, bool]:
    settings, _, _ = runtime()
    if settings.mode == "live":
        raise HTTPException(
            status_code=409,
            detail="live kill switch requires offline two-role signed clearance",
        )
    KillSwitch(settings.kill_switch_path).clear()
    return {"engaged": False}


@app.post("/live/approve")
def approve_live(
    command: LiveApprovalCommand,
    principal: TradeApproverPrincipal,
) -> dict[str, object]:
    _require_identity(principal, command.operator)
    settings, db, _ = runtime()
    if settings.mode != "live":
        raise HTTPException(status_code=403, detail="live approval requires live mode")
    return approve_trade(db, command.source_decision_id, command.operator)


@app.post("/live/orders")
def submit_live(
    command: LiveSubmitCommand,
    principal: TraderPrincipal,
) -> dict[str, object]:
    _require_identity(principal, command.operator)
    if not command.confirm_live:
        raise HTTPException(status_code=400, detail="confirm_live=true is required")
    settings, db, _ = runtime()
    try:
        return submit_live_order(
            db,
            settings,
            broker_adapter(),
            source_decision_id=command.source_decision_id,
            account_id=command.account_id,
            limit_price=command.limit_price,
            initiated_by=command.operator,
            trace_id=command.trace_id or "live_" + uuid.uuid4().hex,
        )
    except BrokerError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    except (PermissionError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


@app.post("/live/orders/{client_order_id}/cancel")
def cancel_live(
    client_order_id: str,
    command: LiveCancelCommand,
    principal: CancelPrincipal,
) -> dict[str, object]:
    _require_identity(principal, command.operator)
    if not command.confirm_live:
        raise HTTPException(status_code=400, detail="confirm_live=true is required")
    settings, db, _ = runtime()
    try:
        return cancel_live_order(
            db,
            settings,
            broker_adapter(),
            client_order_id,
            requested_by=command.operator,
        )
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (PermissionError, ValueError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except BrokerError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/live/orders")
def list_live_orders(principal: LiveViewerPrincipal) -> dict[str, object]:
    _, db, _ = runtime()
    integrity, errors = verify_live_order_ledger(db)
    return {
        "ledger_integrity": integrity,
        "ledger_errors": errors,
        "orders": db.query("SELECT * FROM live_order ORDER BY created_at,client_order_id"),
    }


@app.post("/broker/webhook")
async def broker_webhook(request: Request) -> dict[str, object]:
    _, db, _ = runtime()
    body = await request.body()
    try:
        return process_broker_webhook(
            db,
            broker_adapter(),
            dict(request.headers),
            body,
        )
    except BrokerAuthenticationError as exc:
        raise HTTPException(status_code=401, detail="invalid broker webhook") from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (BrokerError, ValueError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
