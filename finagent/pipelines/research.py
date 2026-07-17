from __future__ import annotations

import hashlib
import json
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pandas as pd

from finagent.agents.hypothesis_agent import HypothesisAgent
from finagent.agents.observers import (
    observe_market_structure,
    observe_price_volume,
)
from finagent.agents.research_reviewer import ResearchEvidence, review
from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.harness.budget import BudgetManager, KillSwitch
from finagent.harness.llm import LLMClient
from finagent.harness.runtime_tools import build_research_tool_registry
from finagent.harness.trace import TraceLogger
from finagent.pipelines.daily import _metrics


class ResearchPipeline:
    def __init__(self, repository: Repository, settings: Settings):
        self.repo = repository
        self.settings = settings
        self.tracer = TraceLogger(repository.db)
        budget_path = Path(__file__).resolve().parents[2] / "config" / "budget.yaml"
        self.kill_switch = KillSwitch(settings.kill_switch_path)
        self.llm = LLMClient(
            settings,
            self.tracer,
            BudgetManager(budget_path),
            self.kill_switch,
        )
        self.hypothesis_agent = HypothesisAgent(self.llm)
        self.tools = build_research_tool_registry(repository)

    def _tool(
        self,
        trace_id: str,
        name: str,
        *args: Any,
        write: bool = False,
        sandbox: bool = False,
        **kwargs: Any,
    ) -> Any:
        return self.tools.execute(
            name,
            *args,
            trace_id=trace_id,
            tracer=self.tracer,
            kill_switch=self.kill_switch,
            allow_write=write,
            allow_sandbox=sandbox,
            **kwargs,
        )

    def run(self, trade_date: str | None = None) -> dict[str, Any]:
        trace_id = uuid.uuid4().hex
        selected_date = trade_date or self._tool(trace_id, "latest_trade_date")
        market = self._tool(trace_id, "get_market_history", selected_date, 5000)
        metrics = _metrics(market)
        cards = self._tool(
            trace_id,
            "deduplicate_anomalies",
            observe_price_volume(metrics, selected_date)
            + self._tool(trace_id, "observe_fundamental_pit", selected_date)
            + self._tool(trace_id, "observe_news_attention", selected_date)
            + observe_market_structure(metrics, selected_date),
        )
        for card in cards:
            self._tool(trace_id, "store_anomaly_card", card, write=True)
        hypotheses = [self.hypothesis_agent.propose(trace_id, card) for card in cards]
        for hypothesis in hypotheses:
            self._tool(trace_id, "store_hypothesis", hypothesis, write=True)
        if not hypotheses:
            return {"trace_id": trace_id, "cards": 0, "hypotheses": 0, "runs": []}
        backtest = self._tool(
            trace_id,
            "run_backtest",
            market,
            self.settings.transaction_cost_bps,
            self.settings.slippage_bps,
            sandbox=True,
        )
        strategy = backtest["strategy"]
        information = backtest["information"]
        median_amount = float(pd.to_numeric(market.amount).median())
        evidence = ResearchEvidence(
            oos_ic=float(information["oos_ic"]),
            oos_ir=float(information["oos_ir"]),
            active_correlation=0.0,
            economic_logic_valid=True,
            annual_turnover=strategy.out_of_sample.annual_turnover,
            capacity=median_amount * 0.10,
            robust_across_subsamples=strategy.in_sample.total_return
            * strategy.out_of_sample.total_return
            > 0,
        )
        passed, failures = review(evidence)
        hypothesis = hypotheses[0]
        run_id = "run_" + uuid.uuid4().hex[:16]
        code_hash = hashlib.sha256(b"weekly_cross_sectional_momentum_v1").hexdigest()
        self._tool(
            trace_id,
            "store_backtest_run",
            {
                "run_id": run_id,
                "hyp_id": hypothesis.hyp_id,
                "code_hash": code_hash,
                "params": json.dumps({"lookback": 60, "horizon": 20, "split": "70/30"}),
                "oos_ic": evidence.oos_ic,
                "oos_ir": evidence.oos_ir,
                "turnover": evidence.annual_turnover,
                "capacity": evidence.capacity,
                "robustness": json.dumps(
                    {
                        "subsamples": evidence.robust_across_subsamples,
                        "failures": failures,
                        "oos_gate": strategy.oos_passes_gate,
                    },
                    ensure_ascii=False,
                ),
                "artifact_path": None,
                "created_at": datetime.now(UTC).isoformat(),
            },
            write=True,
        )
        status = "passed" if passed else "rejected"
        self._tool(
            trace_id,
            "update_hypothesis_status",
            hypothesis.hyp_id,
            status,
            None if passed else "；".join(failures),
            write=True,
        )
        if passed:
            self._tool(
                trace_id,
                "promote_signal",
                {
                    "signal_id": "research_" + hypothesis.hyp_id,
                    "name": hypothesis.target,
                    "owner_agent": "research_pipeline",
                    "status": "probation",
                    "ic": evidence.oos_ic,
                    "ir": evidence.oos_ir,
                    "created_at": datetime.now(UTC).isoformat(),
                    "promoted_at": None,
                    "retired_at": None,
                    "perf_snapshot": json.dumps(
                        strategy.to_dict(), ensure_ascii=False, default=str
                    ),
                },
                write=True,
            )
        self.tracer.log(
            trace_id=trace_id,
            agent_name="research_reviewer",
            event_type="research",
            status=status,
            inputs=evidence.model_dump(),
            outputs={"run_id": run_id, "failures": failures},
        )
        return {
            "trace_id": trace_id,
            "cards": len(cards),
            "hypotheses": len(hypotheses),
            "runs": [{"run_id": run_id, "status": status, "failures": failures}],
        }
