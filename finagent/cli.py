from __future__ import annotations

import argparse
import json
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

import uvicorn

from finagent.capital_gate import (
    evaluate_capital_gate,
    reconcile_and_record_paper_session,
    record_capital_evidence,
)
from finagent.config import Settings
from finagent.controls import clear_kill_switch_with_evidence, kill_switch_hash
from finagent.data.demo import seed_demo_database
from finagent.data.repository import Repository
from finagent.db import Database
from finagent.execution.coordinator import (
    cancel_live_order,
    recover_live_orders,
    submit_live_order,
    verify_live_order_ledger,
)
from finagent.execution.http_adapter import SignedHttpBrokerAdapter
from finagent.harness.budget import KillSwitch
from finagent.harness.runtime_tools import build_trade_tool_registry
from finagent.harness.trace import TraceLogger
from finagent.pipelines.daily import DailyPipeline
from finagent.readiness import runtime_readiness
from finagent.research.backtest import CrossSectionalBacktester


def _runtime(settings: Settings | None = None) -> tuple[Settings, Database, Repository]:
    settings = settings or Settings.from_env()
    db = Database(settings.db_url)
    if db.dialect == "sqlite":
        db.init_schema()
    return settings, db, Repository(db)


def _print(value: object) -> None:
    print(json.dumps(value, ensure_ascii=False, indent=2, default=str))


def main() -> None:
    parser = argparse.ArgumentParser(prog="finagent")
    sub = parser.add_subparsers(dest="command", required=True)
    bootstrap = sub.add_parser("bootstrap-demo")
    bootstrap.add_argument("--stocks", type=int, default=80)
    daily = sub.add_parser("run-daily")
    daily.add_argument("--date")
    replay = sub.add_parser("replay")
    replay.add_argument("trace_id")
    backtest = sub.add_parser("backtest")
    backtest.add_argument("--top-n", type=int, default=20)
    paper = sub.add_parser("paper-demo")
    paper.add_argument("--confirm", action="store_true")
    paper.add_argument("--operator", default="")
    publish = sub.add_parser("publish-report")
    publish.add_argument("--operator", required=True)
    reject = sub.add_parser("reject-report")
    reject.add_argument("--operator", required=True)
    expire = sub.add_parser("expire-reports")
    expire.add_argument("--timeout-minutes", type=int, default=30)
    sub.add_parser("readiness")
    sub.add_parser("capital-status")
    capital_record = sub.add_parser("capital-record")
    capital_record.add_argument("--gate", choices=["real_oos", "broker_audit"], required=True)
    capital_record.add_argument("--date", required=True)
    capital_record.add_argument("--file", type=Path, required=True)
    capital_record.add_argument("--attester", required=True)
    capital_reconcile = sub.add_parser("capital-reconcile")
    capital_reconcile.add_argument("--date", required=True)
    capital_reconcile.add_argument("--file", type=Path, required=True)
    capital_reconcile.add_argument("--attester", required=True)
    capital_signoff = sub.add_parser("capital-signoff")
    capital_signoff.add_argument("--role", choices=["investment", "risk", "data"], required=True)
    capital_signoff.add_argument("--operator", required=True)
    capital_signoff.add_argument("--comment", required=True)
    capital_signoff.add_argument("--date")
    live_approve = sub.add_parser("live-approve")
    live_approve.add_argument("--decision", required=True)
    live_approve.add_argument("--operator", required=True)
    live_submit = sub.add_parser("live-submit")
    live_submit.add_argument("--decision", required=True)
    live_submit.add_argument("--account", required=True)
    live_submit.add_argument("--limit-price", required=True, type=Decimal)
    live_submit.add_argument("--operator", required=True)
    live_submit.add_argument("--trace-id")
    live_submit.add_argument("--confirm-live", action="store_true")
    live_cancel = sub.add_parser("live-cancel")
    live_cancel.add_argument("--client-order-id", required=True)
    live_cancel.add_argument("--operator", required=True)
    live_cancel.add_argument("--confirm-live", action="store_true")
    live_recover = sub.add_parser("live-recover")
    live_recover.add_argument("--confirm-live", action="store_true")
    sub.add_parser("live-status")
    kill_sign = sub.add_parser("kill-clear-signoff")
    kill_sign.add_argument("--role", choices=["investment", "risk"], required=True)
    kill_sign.add_argument("--clearance-id", required=True)
    kill_sign.add_argument("--operator", required=True)
    kill_sign.add_argument("--comment", required=True)
    kill_clear = sub.add_parser("kill-clear")
    kill_clear.add_argument("--clearance-id", required=True)
    kill_clear.add_argument("--confirm-clear", action="store_true")
    serve = sub.add_parser("serve")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()

    if args.command == "serve":
        uvicorn.run("finagent.api:app", host=args.host, port=args.port)
        return
    settings, db, repo = _runtime()
    if args.command == "bootstrap-demo":
        if settings.mode != "demo":
            raise RuntimeError("bootstrap-demo is refused outside demo mode")
        _print(seed_demo_database(db, stocks=args.stocks))
    elif args.command == "run-daily":
        state = DailyPipeline(repo, settings).run(args.date)
        _print(
            {
                "trace_id": state["trace_id"],
                "report_id": state["report"]["report_id"],
                "positions": len(state["portfolio"]["positions"]),
                "cash_weight": state["portfolio"]["cash_weight"],
                "report_path": str(Path("reports") / f"{state['trade_date']}.md"),
            }
        )
    elif args.command == "replay":
        _print(TraceLogger(db).replay(args.trace_id))
    elif args.command == "backtest":
        market = repo.market_history(repo.latest_trade_date(), sessions=5000)
        result = CrossSectionalBacktester(
            top_n=args.top_n,
            transaction_cost_bps=settings.transaction_cost_bps,
            slippage_bps=settings.slippage_bps,
        ).run(market)
        payload = result.to_dict()
        payload["ledger"] = payload["ledger"][-5:]
        _print(payload)
    elif args.command == "paper-demo":
        report = repo.latest_report()
        if not report:
            raise RuntimeError("run the daily pipeline first")
        if report["status"] != "published":
            raise PermissionError("report HITL approval is required before paper trading")
        stats = json.loads(report["stats"]) if isinstance(report["stats"], str) else report["stats"]
        if settings.mode == "live" and stats.get("report_type") != "rebalance":
            raise PermissionError(
                "live paper trading is allowed only for the weekly rebalance report"
            )
        if not args.confirm or not args.operator.strip():
            raise PermissionError("pass --confirm --operator <name> for pre-trade HITL approval")
        trade_tools = build_trade_tool_registry(repo)
        tracer = TraceLogger(db)
        switch = KillSwitch(settings.kill_switch_path)

        def trade_tool(name: str, *values: object, write: bool = False, **kwargs: object):
            return trade_tools.execute(
                name,
                *values,
                trace_id=report["trace_id"],
                tracer=tracer,
                kill_switch=switch,
                allow_write=write,
                **kwargs,
            )

        decisions = trade_tool(
            "get_a_decisions",
            report["trade_date"],
            3,
        )
        orders = []
        for decision in decisions:
            context = trade_tool("get_portfolio_context", report["trade_date"], decision["symbol"])
            if not context:
                continue
            orders.append(
                trade_tool(
                    "coordinate_mock_trade",
                    write=True,
                    audit_trace_id=report["trace_id"],
                    decision=decision,
                    risk_context=context,
                    operator=args.operator,
                    price=float(context["close"]),
                )
            )
        _print({"orders": orders, "account": trade_tool("get_account_snapshot")})
    elif args.command == "publish-report":
        report = repo.latest_report()
        if not report:
            raise RuntimeError("run the daily pipeline first")
        _print(repo.review_report(report["report_id"], args.operator, "publish"))
    elif args.command == "reject-report":
        report = repo.latest_report()
        if not report:
            raise RuntimeError("run the daily pipeline first")
        _print(repo.review_report(report["report_id"], args.operator, "reject"))
    elif args.command == "expire-reports":
        reports = repo.auto_downgrade_pending_reports(args.timeout_minutes, datetime.now(UTC))
        _print({"downgraded": [report["report_id"] for report in reports]})
    elif args.command == "readiness":
        _print(runtime_readiness(settings, db))
    elif args.command == "capital-status":
        _print(evaluate_capital_gate(settings, db))
    elif args.command == "capital-record":
        if settings.mode != "live":
            raise PermissionError("capital evidence recording is refused outside live mode")
        payload = json.loads(args.file.read_text(encoding="utf-8"))
        role = "risk" if args.gate == "real_oos" else "broker_audit"
        record = record_capital_evidence(
            db,
            settings,
            gate_name=args.gate,
            evidence_date=args.date,
            payload=payload,
            attested_by=args.attester,
            attested_role=role,
        )
        _print({"record": record, "capital": evaluate_capital_gate(settings, db)})
    elif args.command == "capital-reconcile":
        if settings.mode != "live":
            raise PermissionError("capital reconciliation is refused outside live mode")
        statement = json.loads(args.file.read_text(encoding="utf-8"))
        result = reconcile_and_record_paper_session(
            db,
            settings,
            evidence_date=args.date,
            external_snapshot=statement,
            attested_by=args.attester,
        )
        _print({**result, "capital": evaluate_capital_gate(settings, db)})
    elif args.command == "capital-signoff":
        if settings.mode != "live":
            raise PermissionError("capital signoff is refused outside live mode")
        capital = evaluate_capital_gate(settings, db)
        prerequisite_names = [
            "real_oos_gate_passed",
            "paper_trading_60_sessions",
            "paper_reconciliation_clean",
            "broker_adapter_audited",
        ]
        if not capital["capital_ledger_integrity"] or not all(
            capital["capital_checks"][name] for name in prerequisite_names
        ):
            raise PermissionError("capital prerequisites must pass before human signoff")
        record = record_capital_evidence(
            db,
            settings,
            gate_name="signoff",
            evidence_date=args.date or date.today().isoformat(),
            payload={
                "role": args.role,
                "scope_hash": capital["capital_scope_hash"],
                "decision": "approve",
                "comment": args.comment,
            },
            attested_by=args.operator,
            attested_role=args.role,
        )
        _print({"record": record, "capital": evaluate_capital_gate(settings, db)})
    elif args.command == "live-approve":
        if settings.mode != "live":
            raise PermissionError("live approval is refused outside live mode")
        from finagent.agents.trader_coordinator import approve_trade

        _print(approve_trade(db, args.decision, args.operator))
    elif args.command == "live-submit":
        if not args.confirm_live:
            raise PermissionError("live-submit requires --confirm-live")
        adapter = SignedHttpBrokerAdapter(settings)
        _print(
            submit_live_order(
                db,
                settings,
                adapter,
                source_decision_id=args.decision,
                account_id=args.account,
                limit_price=args.limit_price,
                initiated_by=args.operator,
                trace_id=args.trace_id or "live_" + uuid.uuid4().hex,
            )
        )
    elif args.command == "live-cancel":
        if not args.confirm_live:
            raise PermissionError("live-cancel requires --confirm-live")
        adapter = SignedHttpBrokerAdapter(settings)
        _print(
            cancel_live_order(
                db,
                settings,
                adapter,
                args.client_order_id,
                requested_by=args.operator,
            )
        )
    elif args.command == "live-recover":
        if not args.confirm_live:
            raise PermissionError("live-recover requires --confirm-live")
        adapter = SignedHttpBrokerAdapter(settings)
        _print({"orders": recover_live_orders(db, adapter)})
    elif args.command == "live-status":
        integrity, errors = verify_live_order_ledger(db)
        _print(
            {
                "ledger_integrity": integrity,
                "ledger_errors": errors,
                "orders": db.query("SELECT * FROM live_order ORDER BY created_at,client_order_id"),
            }
        )
    elif args.command == "kill-clear-signoff":
        if settings.mode != "live":
            raise PermissionError("kill-switch signoff is refused outside live mode")
        record = record_capital_evidence(
            db,
            settings,
            gate_name="kill_switch_clearance",
            evidence_date=date.today().isoformat(),
            payload={
                "clearance_id": args.clearance_id,
                "role": args.role,
                "kill_switch_hash": kill_switch_hash(settings),
                "decision": "approve",
                "comment": args.comment,
            },
            attested_by=args.operator,
            attested_role=args.role,
        )
        _print({"record": record})
    elif args.command == "kill-clear":
        if not args.confirm_clear:
            raise PermissionError("kill-clear requires --confirm-clear")
        _print(
            clear_kill_switch_with_evidence(
                db,
                settings,
                clearance_id=args.clearance_id,
            )
        )


if __name__ == "__main__":
    main()
