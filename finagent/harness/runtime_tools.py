"""Tool registry assembly for the production daily-agent graph."""

from __future__ import annotations

import json
from datetime import date
from typing import Any

from finagent.data.repository import Repository
from finagent.harness.registry import ToolRegistry
from finagent.protocol.signal import SignalObject
from finagent.tools.factors import compute_price_factors
from finagent.tools.fundamental import get_fundamental_pit
from finagent.tools.news import search_news


def build_runtime_tool_registry(
    repository: Repository, vector_news: Any | None = None
) -> ToolRegistry:
    """Bind repository operations to an isolated, audited registry instance."""
    tools = ToolRegistry()

    tools.register("latest_trade_date", rate_limit=10, timeout=10)(repository.latest_trade_date)
    tools.register("get_market_history", rate_limit=20, timeout=120)(repository.market_history)
    tools.register("get_price_adj", rate_limit=500, timeout=30)(repository.price_history)
    tools.register("calc_factor", rate_limit=20, timeout=120)(compute_price_factors)

    @tools.register("get_fundamental_pit", rate_limit=500, timeout=30)
    def fundamental_pit(symbol: str, at: date | str, n_quarters: int = 8) -> list[dict[str, Any]]:
        return get_fundamental_pit(repository.db, symbol, at, n_quarters)

    @tools.register("search_news", rate_limit=500, timeout=30)
    def lexical_news(
        symbol: str,
        t_start: date | str,
        t_end: date | str,
        query: str = "",
        top_k: int = 10,
    ) -> list[dict[str, Any]]:
        return search_news(repository.db, symbol, t_start, t_end, query, top_k)

    if vector_news is not None:
        tools.register("search_news_vector", rate_limit=500, timeout=120)(vector_news.search)

    @tools.register("replace_snapshot", permission="write", rate_limit=30, timeout=60)
    def replace_snapshot(trade_date: str, layer: str, records: list[dict[str, Any]]) -> None:
        repository.replace_snapshot(trade_date, layer, records)

    @tools.register("store_signals", permission="write", rate_limit=20, timeout=120)
    def store_signals(signals: list[SignalObject]) -> None:
        repository.store_signals(signals)

    @tools.register("store_decisions", permission="write", rate_limit=10, timeout=120)
    def store_decisions(decisions: list[dict[str, Any]]) -> None:
        repository.store_decisions(decisions)

    @tools.register("replace_risk_factors", permission="write", rate_limit=10, timeout=120)
    def replace_risk_factors(
        trade_date: str, metrics: list[dict[str, Any]], factor_names: list[str]
    ) -> None:
        for factor_name in factor_names:
            repository.db.execute(
                "DELETE FROM sys_factor_daily WHERE trade_date=? AND factor_name=?",
                (trade_date, factor_name),
            )
        repository.db.executemany(
            """INSERT INTO sys_factor_daily
            (symbol,trade_date,factor_name,factor_value,data_hash) VALUES (?,?,?,?,NULL)""",
            [
                (item["symbol"], trade_date, name, float(item[name]))
                for item in metrics
                for name in factor_names
            ],
        )

    @tools.register("store_report", permission="write", rate_limit=10, timeout=60)
    def store_report(report: dict[str, Any]) -> None:
        repository.store_report(report)

    @tools.register("get_trace_usage", rate_limit=20, timeout=30)
    def get_trace_usage(trace_id: str) -> dict[str, Any]:
        return (
            repository.db.one(
                """SELECT COUNT(*) llm_calls,COALESCE(SUM(prompt_tokens),0) prompt_tokens,
                COALESCE(SUM(completion_tokens),0) completion_tokens,
                COALESCE(SUM(latency_ms),0) llm_latency_ms FROM agent_trace_log
                WHERE trace_id=? AND event_type='llm'""",
                (trace_id,),
            )
            or {}
        )

    @tools.register("count_signal_registry_changes", rate_limit=20, timeout=30)
    def count_signal_registry_changes(trade_date: str) -> int:
        return int(
            repository.db.scalar(
                "SELECT COUNT(*) FROM agent_signal_registry WHERE DATE(created_at)=?",
                (trade_date,),
            )
            or 0
        )

    return tools


def build_research_tool_registry(repository: Repository) -> ToolRegistry:
    """Extend the runtime registry with research-only reads, writes, and sandbox work."""
    from finagent.agents.observers import deduplicate, observe_fundamental, observe_news_attention
    from finagent.research.backtest import (
        CrossSectionalBacktester,
        momentum_information_coefficient,
    )

    tools = build_runtime_tool_registry(repository)

    @tools.register("deduplicate_anomalies", rate_limit=10, timeout=30)
    def deduplicate_anomalies(cards: list[Any]) -> list[Any]:
        return deduplicate(repository.db, cards)

    @tools.register("observe_fundamental_pit", rate_limit=10, timeout=120)
    def fundamental_observer(trade_date: str) -> list[Any]:
        return observe_fundamental(repository.db, trade_date)

    @tools.register("observe_news_attention", rate_limit=10, timeout=120)
    def news_observer(trade_date: str) -> list[Any]:
        return observe_news_attention(repository.db, trade_date)

    @tools.register("run_backtest", permission="sandbox", rate_limit=5, timeout=600)
    def run_backtest(
        market: Any, transaction_cost_bps: float, slippage_bps: float
    ) -> dict[str, Any]:
        strategy = CrossSectionalBacktester(
            transaction_cost_bps=transaction_cost_bps,
            slippage_bps=slippage_bps,
        ).run(market)
        return {
            "strategy": strategy,
            "information": momentum_information_coefficient(market),
        }

    @tools.register("store_anomaly_card", permission="write", rate_limit=50, timeout=30)
    def store_anomaly_card(card: Any) -> None:
        repository.db.execute(
            """INSERT INTO agent_anomaly_card
            (card_id,observer,anomaly_type,scope,description,evidence,novelty_score,created_at,dedup_status)
            VALUES (?,?,?,?,?,?,?,?,?)""",
            (
                card.card_id,
                card.observer,
                card.anomaly_type,
                card.scope,
                card.description,
                json.dumps(card.evidence, ensure_ascii=False),
                card.novelty_score,
                card.created_at,
                card.dedup_status,
            ),
        )

    @tools.register("store_hypothesis", permission="write", rate_limit=50, timeout=30)
    def store_hypothesis(hypothesis: Any) -> None:
        repository.db.execute(
            """INSERT INTO agent_hypothesis
            (hyp_id,card_id,target,direction,window_days,falsify_condition,economic_logic,status,
             reject_reason,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (
                hypothesis.hyp_id,
                hypothesis.card_id,
                hypothesis.target,
                hypothesis.direction,
                hypothesis.window_days,
                hypothesis.falsify_condition,
                hypothesis.economic_logic,
                hypothesis.status,
                hypothesis.reject_reason,
                hypothesis.created_at,
            ),
        )

    @tools.register("store_backtest_run", permission="write", rate_limit=10, timeout=30)
    def store_backtest_run(record: dict[str, Any]) -> None:
        repository.db.execute(
            """INSERT INTO agent_backtest_run
            (run_id,hyp_id,code_hash,params,oos_ic,oos_ir,turnover,capacity,robustness,
             artifact_path,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (
                record["run_id"],
                record["hyp_id"],
                record["code_hash"],
                record["params"],
                record["oos_ic"],
                record["oos_ir"],
                record["turnover"],
                record["capacity"],
                record["robustness"],
                record.get("artifact_path"),
                record["created_at"],
            ),
        )

    @tools.register("update_hypothesis_status", permission="write", rate_limit=20, timeout=30)
    def update_hypothesis_status(hyp_id: str, status: str, reject_reason: str | None) -> None:
        repository.db.execute(
            "UPDATE agent_hypothesis SET status=?,reject_reason=? WHERE hyp_id=?",
            (status, reject_reason, hyp_id),
        )

    @tools.register("promote_signal", permission="write", rate_limit=10, timeout=30)
    def promote_signal(record: dict[str, Any]) -> None:
        repository.db.execute(
            """INSERT INTO agent_signal_registry
            (signal_id,name,owner_agent,status,ic,ir,created_at,promoted_at,retired_at,perf_snapshot)
            VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (
                record["signal_id"],
                record["name"],
                record["owner_agent"],
                record["status"],
                record["ic"],
                record["ir"],
                record["created_at"],
                record.get("promoted_at"),
                record.get("retired_at"),
                record["perf_snapshot"],
            ),
        )

    return tools


def build_trade_tool_registry(repository: Repository) -> ToolRegistry:
    """Assemble the audited tools used by the paper-trading coordinator path."""
    from finagent.agents.trader_coordinator import coordinate_mock_trade, get_account_snapshot

    tools = build_runtime_tool_registry(repository)

    @tools.register("get_a_decisions", rate_limit=20, timeout=30)
    def get_a_decisions(trade_date: str, limit: int = 3) -> list[dict[str, Any]]:
        return repository.db.query(
            """SELECT * FROM agent_decision_archive
            WHERE trade_date=? AND rating='A' ORDER BY final_score DESC LIMIT ?""",
            (trade_date, limit),
        )

    @tools.register("get_portfolio_context", rate_limit=100, timeout=30)
    def get_portfolio_context(trade_date: str, symbol: str) -> dict[str, Any] | None:
        snapshot = repository.db.one(
            """SELECT meta FROM agent_funnel_snapshot
            WHERE trade_date=? AND layer='portfolio' AND symbol=?""",
            (trade_date, symbol),
        )
        if not snapshot:
            return None
        payload = snapshot["meta"]
        return json.loads(payload) if isinstance(payload, str) else payload

    @tools.register("coordinate_mock_trade", permission="write", rate_limit=20, timeout=60)
    def execute_mock_trade(
        *,
        audit_trace_id: str,
        decision: dict[str, Any],
        risk_context: dict[str, Any],
        operator: str,
        price: float,
        account_id: str = "demo",
    ) -> dict[str, Any]:
        return coordinate_mock_trade(
            repository.db,
            trace_id=audit_trace_id,
            decision=decision,
            risk_context=risk_context,
            operator=operator,
            price=price,
            account_id=account_id,
        )

    @tools.register("get_account_snapshot", rate_limit=20, timeout=30)
    def account_snapshot(account_id: str = "demo") -> dict[str, Any]:
        return get_account_snapshot(repository.db, account_id)

    return tools
