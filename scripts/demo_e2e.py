from __future__ import annotations

import json

from finagent.config import Settings
from finagent.data.demo import seed_demo_database
from finagent.data.repository import Repository
from finagent.db import Database
from finagent.harness.budget import KillSwitch
from finagent.harness.runtime_tools import build_trade_tool_registry
from finagent.harness.trace import TraceLogger
from finagent.pipelines.daily import DailyPipeline


def main() -> None:
    settings = Settings.from_env()
    if settings.mode != "demo":
        raise RuntimeError("demo_e2e refuses to run when FINAGENT_MODE is not demo")
    db = Database(settings.db_url)
    seed = seed_demo_database(db)
    repo = Repository(db)
    state = DailyPipeline(repo, settings).run()
    repo.review_report(state["report"]["report_id"], "demo_operator", "publish")
    decisions = {item["symbol"]: item for item in state["decisions"]}
    trade_tools = build_trade_tool_registry(repo)
    tracer = TraceLogger(db)
    switch = KillSwitch(settings.kill_switch_path)

    def trade_tool(name: str, *values: object, write: bool = False, **kwargs: object):
        return trade_tools.execute(
            name,
            *values,
            trace_id=state["trace_id"],
            tracer=tracer,
            kill_switch=switch,
            allow_write=write,
            **kwargs,
        )

    orders = []
    for position in state["portfolio"]["positions"]:
        decision = decisions[position["symbol"]]
        if decision["rating"] != "A":
            continue
        orders.append(
            trade_tool(
                "coordinate_mock_trade",
                write=True,
                audit_trace_id=state["trace_id"],
                decision=decision,
                risk_context=position,
                operator="demo_trade_operator",
                price=position["close"],
            )
        )
    print(
        json.dumps(
            {
                "seed": seed,
                "trace_id": state["trace_id"],
                "report_id": state["report"]["report_id"],
                "orders": orders,
                "account": trade_tool("get_account_snapshot"),
                "trade_events": db.query(
                    """SELECT event_type,status,output_summary FROM agent_trace_log
                    WHERE trace_id=? AND agent_name='trader_coordinator' ORDER BY id""",
                    (state["trace_id"],),
                ),
            },
            ensure_ascii=False,
            indent=2,
            default=str,
        )
    )


if __name__ == "__main__":
    main()
