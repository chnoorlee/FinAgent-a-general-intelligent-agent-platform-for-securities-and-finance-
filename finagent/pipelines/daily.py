from __future__ import annotations

import time
import uuid
from datetime import date, timedelta
from pathlib import Path
from typing import Any, TypedDict

import numpy as np
import pandas as pd
from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph

from finagent.agents.debate import DebateAgent, cap_a_ratings
from finagent.agents.fundamental_agent import FundamentalAgent
from finagent.agents.macro_agent import MacroAgent
from finagent.agents.report_agent import build_report
from finagent.agents.risk_agent import build_portfolio
from finagent.agents.sentiment_agent import SentimentAgent
from finagent.agents.technical_agent import generate_technical_signal
from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.harness.budget import BudgetManager, KillSwitch
from finagent.harness.llm import LLMClient
from finagent.harness.runtime_tools import build_runtime_tool_registry
from finagent.harness.trace import TraceLogger
from finagent.protocol.signal import SignalObject
from finagent.tools.fundamental import growth_quality_metrics
from finagent.tools.news import reciprocal_rank_fusion
from finagent.tools.risk import risk_statistics
from finagent.vector_store import EmbeddingClient, PgVectorNewsStore, VectorNewsSearch


class DailyState(TypedDict, total=False):
    trade_date: str
    trace_id: str
    started_at: float
    qc: dict[str, Any]
    session_dates: list[str]
    metrics: list[dict[str, Any]]
    candidate_pool: list[dict[str, Any]]
    watch_pool: list[dict[str, Any]]
    selected_pool: list[dict[str, Any]]
    signal_payloads: dict[str, list[dict[str, Any]]]
    sentiment_meta: dict[str, dict[str, Any]]
    fundamental_reports: dict[str, dict[str, Any]]
    macro: dict[str, Any]
    decisions: list[dict[str, Any]]
    portfolio: dict[str, Any]
    report: dict[str, Any]


def _valid_quotes(frame: pd.DataFrame) -> np.ndarray:
    valid = np.ones(len(frame), dtype=bool)
    quotes = {}
    for column in ("open", "high", "low", "close", "adj_factor", "volume", "amount"):
        values = quotes[column] = pd.to_numeric(frame[column], errors="coerce").to_numpy(
            dtype=float, na_value=np.nan
        )
        # Zero turnover is possible during a halt. A zero price is never a valid quote.
        valid &= np.isfinite(values) & (
            values >= 0 if column in ("volume", "amount") else values > 0
        )
    for price in ("open", "close"):
        valid &= (quotes["low"] <= quotes[price]) & (quotes[price] <= quotes["high"])
    return valid & ((quotes["volume"] == 0) == (quotes["amount"] == 0))


def _screen_history(history: pd.DataFrame, trade_date: str) -> tuple[pd.DataFrame, dict[str, int]]:
    """Remove entire series before they can affect benchmark returns or cross-sectional ranks."""
    if history.empty:
        return history, {"excluded_stale": 0, "excluded_invalid": 0, "excluded_short": 0}
    by_symbol = history.groupby("symbol", sort=False)
    stale = by_symbol.trade_date.max().ne(pd.Timestamp(trade_date))
    valid = (
        pd.Series(_valid_quotes(history), index=history.index)
        .groupby(history.symbol, sort=False)
        .all()
    )
    # Use actual market sessions. New listings need only cover dates since their first quote.
    calendar = pd.DatetimeIndex(history.trade_date.unique()).sort_values()
    expected = len(calendar) - calendar.get_indexer(by_symbol.trade_date.min())
    valid &= by_symbol.size().eq(expected)
    invalid = ~stale & ~valid
    short = ~stale & valid & (by_symbol.size() < 61)
    excluded = stale | invalid | short
    counts = {
        "excluded_stale": int(stale.sum()),
        "excluded_invalid": int(invalid.sum()),
        "excluded_short": int(short.sum()),
    }
    return history[history.symbol.isin(excluded.index[~excluded])], counts


def _metrics(history: pd.DataFrame) -> pd.DataFrame:
    if history.empty:
        return pd.DataFrame()
    rows: list[dict[str, Any]] = []
    benchmark_returns = (
        history.pivot(index="trade_date", columns="symbol", values="close")
        .astype(float)
        .pct_change(fill_method=None)
        .mean(axis=1)
    )
    for symbol, group in history.groupby("symbol", sort=False):
        group = group.sort_values("trade_date")
        if len(group) < 61:
            continue
        close = group.close.astype(float)
        returns = close.pct_change(fill_method=None)
        last = group.iloc[-1]
        item = {
            "symbol": symbol,
            "name": last["name"],
            "industry": last["industry"],
            "trade_date": last["trade_date"].date().isoformat(),
            "close": float(last["close"]),
            "volume": float(last["volume"] or 0),
            "amount_20d": float(group.amount.astype(float).tail(20).mean()),
            "mom_20d": float(close.iloc[-1] / close.iloc[-21] - 1),
            "mom_60d": float(close.iloc[-1] / close.iloc[-61] - 1),
            "vol_20d": float(returns.tail(20).std(ddof=0)),
            "listed_sessions": len(group),
            "adj_complete": bool(group.adj_factor.tail(60).notna().all()),
            "halted": float(last["volume"] or 0) <= 0,
            "is_st": "ST" in str(last["name"]).upper(),
        }
        item.update(risk_statistics(close.set_axis(group.trade_date), benchmark_returns))
        rows.append(item)
    frame = pd.DataFrame(rows)
    if not frame.empty:
        frame["vol_percentile"] = frame.vol_20d.rank(pct=True, method="max")
        for column in ["mom_20d", "mom_60d"]:
            frame[column + "_rank"] = frame[column].rank(pct=True)
        frame["vol_rank"] = 1 - frame.vol_20d.rank(pct=True)
        frame["t0_score"] = (
            frame.mom_20d_rank * 0.45 + frame.mom_60d_rank * 0.35 + frame.vol_rank * 0.20
        )
    return frame


class DailyPipeline:
    def __init__(self, repository: Repository, settings: Settings):
        self.repo = repository
        self.settings = settings
        self.tracer = TraceLogger(repository.db)
        self.kill_switch = KillSwitch(settings.kill_switch_path)
        budget_path = Path(__file__).resolve().parents[2] / "config" / "budget.yaml"
        self.budgets = BudgetManager(budget_path)
        self.llm = LLMClient(settings, self.tracer, self.budgets, self.kill_switch)
        self.sentiment_agent = SentimentAgent(self.llm)
        self.fundamental_agent = FundamentalAgent(self.llm)
        self.macro_agent = MacroAgent(self.llm)
        self.debate_agent = DebateAgent(self.llm)
        self.vector_news: VectorNewsSearch | None = None
        if settings.mode == "live" and settings.embedding_base_url and settings.pgvector_url:
            self.vector_news = VectorNewsSearch(
                EmbeddingClient(
                    settings.embedding_base_url,
                    settings.embedding_model,
                    settings.embedding_api_key,
                ),
                PgVectorNewsStore(settings.pgvector_url, settings.embedding_dimension),
            )
        self.tools = build_runtime_tool_registry(repository, self.vector_news)
        self.graph = self._build_graph()

    def _guard(self) -> None:
        self.kill_switch.check()

    def _tool(
        self,
        state: DailyState,
        name: str,
        *args: Any,
        write: bool = False,
        **kwargs: Any,
    ) -> Any:
        return self.tools.execute(
            name,
            *args,
            trace_id=state["trace_id"],
            tracer=self.tracer,
            kill_switch=self.kill_switch,
            allow_write=write,
            **kwargs,
        )

    def _build_graph(self):
        graph = StateGraph(DailyState)
        for name, function in [
            ("qc", self.qc),
            ("funnel_l1", self.funnel_l1),
            ("funnel_l2", self.funnel_l2),
            ("sentiment", self.sentiment),
            ("fundamental", self.fundamental),
            ("macro", self.macro),
            ("debate", self.debate),
            ("risk", self.risk),
            ("report", self.report),
        ]:
            graph.add_node(name, function)
        graph.add_edge(START, "qc")
        graph.add_edge("qc", "funnel_l1")
        graph.add_edge("funnel_l1", "funnel_l2")
        graph.add_edge("funnel_l2", "sentiment")
        graph.add_edge("sentiment", "fundamental")
        graph.add_edge("fundamental", "macro")
        graph.add_edge("macro", "debate")
        graph.add_edge("debate", "risk")
        graph.add_edge("risk", "report")
        graph.add_edge("report", END)
        return graph.compile(checkpointer=MemorySaver())

    def qc(self, state: DailyState) -> dict[str, Any]:
        self._guard()
        history = self._tool(state, "get_market_history", state["trade_date"], sessions=320)
        history, exclusions = _screen_history(history, state["trade_date"])
        metrics = _metrics(history)
        sessions = int(history.trade_date.nunique()) if not history.empty else 0
        metadata_complete = bool(
            not metrics.empty
            and metrics["name"].notna().all()
            and metrics["industry"].notna().all()
            and metrics["name"].astype(str).str.strip().ne("").all()
            and metrics["industry"].astype(str).str.strip().ne("").all()
        )
        status = (
            "passed" if sessions >= 250 and len(metrics) >= 20 and metadata_complete else "blocked"
        )
        qc = {
            "status": status,
            "trade_date": state["trade_date"],
            "sessions": sessions,
            "symbols": len(metrics),
            "security_metadata_complete": metadata_complete,
            **exclusions,
        }
        with self.tracer.span(state["trace_id"], "qc_t0", qc) as result:
            result.update(qc)
        if status == "blocked":
            raise RuntimeError(f"data quality blocked downstream: {qc}")
        calendar = pd.DatetimeIndex(history.trade_date.unique()).sort_values()
        return {
            "qc": qc,
            "session_dates": calendar.strftime("%Y-%m-%d").tolist(),
            "metrics": metrics.to_dict("records"),
        }

    def funnel_l1(self, state: DailyState) -> dict[str, Any]:
        self._guard()
        frame = pd.DataFrame(state["metrics"])
        eligible = frame[
            (~frame.is_st)
            & (~frame.halted)
            & (frame.listed_sessions >= 250)
            & (frame.amount_20d >= self.settings.min_20d_amount)
            & frame.adj_complete
        ].copy()
        records = eligible.sort_values("t0_score", ascending=False).to_dict("records")
        self._tool(state, "replace_snapshot", state["trade_date"], "candidate", records, write=True)
        with self.tracer.span(state["trace_id"], "funnel_l1_t0", {"input": len(frame)}) as result:
            result["candidate_count"] = len(records)
        return {"candidate_pool": records}

    def funnel_l2(self, state: DailyState) -> dict[str, Any]:
        self._guard()
        accepted: list[dict[str, Any]] = []
        for item in state["candidate_pool"]:
            rows = self._tool(state, "get_fundamental_pit", item["symbol"], state["trade_date"], 8)
            quality = growth_quality_metrics(rows)
            debt_ok = (quality["debt_ratio"] or 1) < 0.70
            cash_ok = (quality["ocf_to_profit"] or 0) > 0
            growth_ok = (quality["rev_growth"] or -1) > 0
            if debt_ok and cash_ok and growth_ok:
                record = dict(item)
                record["fundamental_prefilter"] = quality
                accepted.append(record)
        accepted.sort(key=lambda item: item["t0_score"], reverse=True)
        records = accepted[:200]
        self._tool(state, "replace_snapshot", state["trade_date"], "watch", records, write=True)
        with self.tracer.span(
            state["trace_id"], "funnel_l2_t0", {"input": len(state["candidate_pool"])}
        ) as result:
            result["watch_count"] = len(records)
        return {"watch_pool": records}

    def sentiment(self, state: DailyState) -> dict[str, Any]:
        self._guard()
        trade_day = date.fromisoformat(state["trade_date"])
        signal_payloads: dict[str, list[dict[str, Any]]] = {}
        sentiment_meta: dict[str, dict[str, Any]] = {}
        ranked: list[dict[str, Any]] = []
        all_signals: list[SignalObject] = []
        if not state.get("session_dates"):
            raise RuntimeError("missing session calendar for technical signals; rerun daily QC")
        calendar = pd.DatetimeIndex(state["session_dates"])
        for index, item in enumerate(state["watch_pool"], 1):
            symbol = item["symbol"]
            frame = self._tool(state, "get_price_adj", symbol, trade_day, 320)
            # A scheduled run can resume after the source data has changed since QC.
            if (
                len(frame) < 250
                or frame.index[-1] != pd.Timestamp(trade_day)
                or not frame.index.equals(calendar[-item["listed_sessions"] :])
                or not _valid_quotes(frame).all()
                or float(frame.volume.iloc[-1]) <= 0
            ):
                raise RuntimeError(
                    f"stale or invalid prices block technical signal: {symbol} {trade_day}"
                )
            technical = generate_technical_signal(symbol, trade_day, frame, index)
            query = "风险 订单 政策"
            lexical_news = self._tool(
                state,
                "search_news",
                symbol,
                trade_day - timedelta(days=5),
                trade_day,
                query,
                15,
            )
            if self.vector_news:
                vector_news = self._tool(
                    state,
                    "search_news_vector",
                    symbol,
                    trade_day - timedelta(days=5),
                    trade_day,
                    query,
                    15,
                )
                news = reciprocal_rank_fusion([lexical_news, vector_news], top_k=15)
            else:
                news = lexical_news
            sentiment, major_negative, events = self.sentiment_agent.analyze(
                trace_id=state["trace_id"],
                symbol=symbol,
                trade_date=trade_day,
                news=news,
                sequence=index + 200000,
            )
            all_signals.extend([technical, sentiment])
            signal_payloads[symbol] = [
                technical.model_dump(mode="json"),
                sentiment.model_dump(mode="json"),
            ]
            sentiment_meta[symbol] = {"major_negative": major_negative, "events": events}
            if not major_negative:
                candidate = dict(item)
                candidate["sentiment_score"] = sentiment.score
                candidate["technical_score"] = technical.score
                candidate["selection_score"] = (
                    item["t0_score"] * 0.6 + technical.score * 0.25 + sentiment.score * 0.15
                )
                ranked.append(candidate)
        ranked.sort(key=lambda item: item["selection_score"], reverse=True)
        selected = ranked[:50]
        self._tool(state, "store_signals", all_signals, write=True)
        self._tool(state, "replace_snapshot", state["trade_date"], "selected", selected, write=True)
        with self.tracer.span(
            state["trace_id"], "sentiment_and_technical", {"watch": len(state["watch_pool"])}
        ) as result:
            result.update({"selected": len(selected), "signals": len(all_signals)})
        return {
            "selected_pool": selected,
            "signal_payloads": signal_payloads,
            "sentiment_meta": sentiment_meta,
        }

    def fundamental(self, state: DailyState) -> dict[str, Any]:
        self._guard()
        trade_day = date.fromisoformat(state["trade_date"])
        reports: dict[str, dict[str, Any]] = {}
        payloads = dict(state["signal_payloads"])
        signals: list[SignalObject] = []
        for index, item in enumerate(state["selected_pool"], 1):
            symbol = item["symbol"]
            rows = self._tool(state, "get_fundamental_pit", symbol, trade_day, 8)
            signal, report = self.fundamental_agent.analyze(
                trace_id=state["trace_id"],
                symbol=symbol,
                trade_date=trade_day,
                rows=rows,
                sequence=index + 400000,
            )
            reports[symbol] = report
            payloads[symbol] = payloads[symbol] + [signal.model_dump(mode="json")]
            signals.append(signal)
        self._tool(state, "store_signals", signals, write=True)
        with self.tracer.span(
            state["trace_id"], "fundamental_agent", {"selected": len(state["selected_pool"])}
        ) as result:
            result["reports"] = len(reports)
        return {"fundamental_reports": reports, "signal_payloads": payloads}

    def macro(self, state: DailyState) -> dict[str, Any]:
        self._guard()
        result = self.macro_agent.analyze(
            trace_id=state["trace_id"], metrics=pd.DataFrame(state["metrics"])
        )
        with self.tracer.span(
            state["trace_id"], "macro_agent", {"symbols": len(state["metrics"])}
        ) as trace:
            trace.update(result)
        return {"macro": result}

    def debate(self, state: DailyState) -> dict[str, Any]:
        self._guard()
        selected = sorted(
            state["selected_pool"], key=lambda item: item["selection_score"], reverse=True
        )[:30]
        decisions: list[dict[str, Any]] = []
        for index, item in enumerate(selected, 1):
            symbol = item["symbol"]
            signals = [
                SignalObject.model_validate(payload) for payload in state["signal_payloads"][symbol]
            ]
            decisions.append(
                self.debate_agent.decide(
                    trace_id=state["trace_id"],
                    trade_date=state["trade_date"],
                    symbol=symbol,
                    signals=signals,
                    fundamental_report=state["fundamental_reports"][symbol],
                    major_negative=state["sentiment_meta"][symbol]["major_negative"],
                    ordinal=index,
                )
            )
        cap_a_ratings(decisions)
        self._tool(state, "store_decisions", decisions, write=True)
        self._tool(state, "replace_snapshot", state["trade_date"], "debate", decisions, write=True)
        with self.tracer.span(
            state["trace_id"], "debate_reviewer", {"pool": len(selected)}
        ) as result:
            result["decisions"] = len(decisions)
            result["a_ratings"] = sum(item["rating"] == "A" for item in decisions)
        return {"decisions": decisions}

    def risk(self, state: DailyState) -> dict[str, Any]:
        self._guard()
        metrics = {item["symbol"]: item for item in state["metrics"]}
        candidates: list[dict[str, Any]] = []
        for decision in state["decisions"]:
            item = dict(decision)
            item.update(metrics[decision["symbol"]])
            item["major_negative"] = state["sentiment_meta"][decision["symbol"]]["major_negative"]
            candidates.append(item)
        portfolio = build_portfolio(
            candidates,
            top_n=20,
            max_symbol_weight=self.settings.max_symbol_weight,
            max_industry_weight=self.settings.max_industry_weight,
            min_amount=self.settings.min_20d_amount,
        )
        risk_factor_names = ["beta_250d", "vol_20d", "max_drawdown_250d", "var_95"]
        self._tool(
            state,
            "replace_risk_factors",
            state["trade_date"],
            state["metrics"],
            risk_factor_names,
            write=True,
        )
        self._tool(
            state,
            "replace_snapshot",
            state["trade_date"],
            "portfolio",
            portfolio["positions"],
            write=True,
        )
        with self.tracer.span(
            state["trace_id"], "risk_agent_t0", {"candidates": len(candidates)}
        ) as result:
            result.update(
                {"positions": len(portfolio["positions"]), "vetoes": len(portfolio["vetoes"])}
            )
        return {"portfolio": portfolio}

    def report(self, state: DailyState) -> dict[str, Any]:
        self._guard()
        report = build_report(
            trace_id=state["trace_id"],
            trade_date=state["trade_date"],
            macro=state["macro"],
            portfolio=state["portfolio"],
            decisions=state["decisions"],
            fundamental_reports=state["fundamental_reports"],
            sentiment_meta=state["sentiment_meta"],
            qc=state["qc"],
            stats=self._report_stats(state),
        )
        self._tool(state, "store_report", report, write=True)
        report_dir = Path("reports")
        report_dir.mkdir(exist_ok=True)
        (report_dir / f"{state['trade_date']}.md").write_text(
            report["content_md"], encoding="utf-8"
        )
        with self.tracer.span(
            state["trace_id"], "report_agent", {"positions": len(state["portfolio"]["positions"])}
        ) as result:
            result["report_id"] = report["report_id"]
        return {"report": report}

    def run(self, trade_date: str | None = None, trace_id: str | None = None) -> DailyState:
        trace = trace_id or uuid.uuid4().hex
        bootstrap_state: DailyState = {"trace_id": trace}
        selected_date = trade_date or self._tool(bootstrap_state, "latest_trade_date")
        initial: DailyState = {
            "trade_date": selected_date,
            "trace_id": trace,
            "started_at": time.time(),
        }
        return self.graph.invoke(initial, config={"configurable": {"thread_id": trace}})

    def _report_stats(self, state: DailyState) -> dict[str, Any]:
        usage = self._tool(state, "get_trace_usage", state["trace_id"])
        registry_changes = self._tool(state, "count_signal_registry_changes", state["trade_date"])
        decisions = state["decisions"]
        a_ratings = sum(item["rating"] == "A" for item in decisions)
        trade_day = date.fromisoformat(state["trade_date"])
        return {
            "elapsed_ms": int((time.time() - state["started_at"]) * 1000),
            "report_type": "rebalance" if trade_day.weekday() == 0 else "observation",
            "llm_calls": int(usage.get("llm_calls") or 0),
            "prompt_tokens": int(usage.get("prompt_tokens") or 0),
            "completion_tokens": int(usage.get("completion_tokens") or 0),
            "llm_latency_ms": int(usage.get("llm_latency_ms") or 0),
            "signal_registry_changes": registry_changes,
            "a_rating_ratio": a_ratings / max(len(decisions), 1),
            "rating_inflation_alert": a_ratings / max(len(decisions), 1) > 0.30,
        }
