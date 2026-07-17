from __future__ import annotations

import argparse
import json
import uuid
from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph
from sqlalchemy import create_engine, text

from finagent.config import Settings
from finagent.db import Database
from finagent.harness.budget import BudgetManager, KillSwitch
from finagent.harness.llm import LLMClient
from finagent.harness.trace import TraceLogger


class HelloState(TypedDict, total=False):
    symbol: str
    trace_id: str
    trade_dates: list[str]
    closes: list[float]
    summary: str


def run(symbol: str, settings: Settings | None = None) -> dict[str, object]:
    settings = settings or Settings.from_env()
    db = Database(settings.db_url)
    tracer = TraceLogger(db)
    trace_id = uuid.uuid4().hex
    llm = LLMClient(settings, tracer, BudgetManager(), KillSwitch(settings.kill_switch_path))
    engine = create_engine(settings.db_url, pool_pre_ping=True)

    def query_prices(state: HelloState) -> dict[str, Any]:
        query = text(
            """SELECT trade_date,close FROM sys_daily_price_qfq
            WHERE symbol=:symbol ORDER BY trade_date DESC LIMIT 20"""
        )
        with engine.connect() as connection:
            rows = [dict(row._mapping) for row in connection.execute(query, {"symbol": symbol})]
        rows.reverse()
        if not rows:
            raise RuntimeError(f"symbol not found: {symbol}")
        payload = {
            "trade_dates": [str(item["trade_date"])[:10] for item in rows],
            "closes": [round(float(item["close"]), 4) for item in rows],
        }
        tracer.log(
            trace_id=state["trace_id"],
            agent_name="hello_sql",
            event_type="tool",
            status="ok",
            inputs={"sql": str(query), "symbol": symbol},
            outputs=payload,
        )
        return payload

    def summarize(state: HelloState) -> dict[str, str]:
        closes = state["closes"]
        change = closes[-1] / closes[0] - 1
        summary = llm.complete_text(
            trace_id=state["trace_id"],
            agent_name="hello_t1",
            prompt=f"仅根据20日收盘价判断{symbol}趋势：{closes}",
            fallback=lambda: (
                f"近20个交易日累计变动{change:.2%}，规则判断为{'上行' if change > 0 else '下行'}。"
            ),
        )
        return {"summary": summary}

    graph = StateGraph(HelloState)
    graph.add_node("sql", query_prices)
    graph.add_node("summarize", summarize)
    graph.add_edge(START, "sql")
    graph.add_edge("sql", "summarize")
    graph.add_edge("summarize", END)
    try:
        state = graph.compile().invoke({"symbol": symbol, "trace_id": trace_id})
    finally:
        engine.dispose()
    return {
        "trace_id": trace_id,
        "symbol": symbol,
        "trade_dates": state["trade_dates"],
        "closes": state["closes"],
        "summary": state["summary"],
        "trace_events": tracer.replay(trace_id),
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--symbol", default="600519")
    args = parser.parse_args()
    print(json.dumps(run(args.symbol), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
