from __future__ import annotations

import json
import time
import uuid
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.pipelines.daily import DailyPipeline, DailyState

STAGE_ORDER = ("qc", "funnel", "sentiment", "analysis", "risk", "report")


def _json_default(value: Any) -> Any:
    if isinstance(value, np.integer | np.floating | np.bool_):
        return value.item()
    if isinstance(value, pd.Timestamp):
        return value.isoformat()
    raise TypeError(f"state value is not JSON serializable: {type(value).__name__}")


class StagedDailyRunner:
    """Persist the six scheduled stages so a process restart can resume safely."""

    def __init__(self, repository: Repository, settings: Settings, state_path: str | Path):
        self.repo = repository
        self.pipeline = DailyPipeline(repository, settings)
        self.state_path = Path(state_path)

    def _save(self, state: DailyState) -> None:
        self.state_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.state_path.with_suffix(self.state_path.suffix + ".tmp")
        temporary.write_text(
            json.dumps(state, ensure_ascii=False, default=_json_default), encoding="utf-8"
        )
        temporary.replace(self.state_path)

    def _load(self) -> DailyState:
        if not self.state_path.exists():
            raise RuntimeError("scheduled pipeline has no persisted state; run the qc stage first")
        return json.loads(self.state_path.read_text(encoding="utf-8"))

    @staticmethod
    def _completed(state: DailyState) -> list[str]:
        return list(state.get("completed_stages", []))

    def _require_previous(self, state: DailyState, stage: str) -> None:
        index = STAGE_ORDER.index(stage)
        expected = list(STAGE_ORDER[:index])
        if self._completed(state) != expected:
            raise RuntimeError(
                f"stage order violation for {stage}: expected completed={expected}, "
                f"actual={self._completed(state)}"
            )

    def _finish(self, state: DailyState, stage: str) -> DailyState:
        state["completed_stages"] = [*self._completed(state), stage]
        self._save(state)
        return state

    def qc(self, trade_date: str | None = None) -> DailyState:
        selected_date = trade_date or self.repo.latest_trade_date()
        state: DailyState = {
            "trade_date": selected_date,
            "trace_id": uuid.uuid4().hex,
            "started_at": time.time(),
            "completed_stages": [],
        }
        state.update(self.pipeline.qc(state))
        return self._finish(state, "qc")

    def funnel(self) -> DailyState:
        state = self._load()
        self._require_previous(state, "funnel")
        state.update(self.pipeline.funnel_l1(state))
        state.update(self.pipeline.funnel_l2(state))
        return self._finish(state, "funnel")

    def sentiment(self) -> DailyState:
        state = self._load()
        self._require_previous(state, "sentiment")
        state.update(self.pipeline.sentiment(state))
        return self._finish(state, "sentiment")

    def analysis(self) -> DailyState:
        state = self._load()
        self._require_previous(state, "analysis")
        state.update(self.pipeline.fundamental(state))
        state.update(self.pipeline.macro(state))
        state.update(self.pipeline.debate(state))
        return self._finish(state, "analysis")

    def risk(self) -> DailyState:
        state = self._load()
        self._require_previous(state, "risk")
        state.update(self.pipeline.risk(state))
        return self._finish(state, "risk")

    def report(self) -> DailyState:
        state = self._load()
        self._require_previous(state, "report")
        state.update(self.pipeline.report(state))
        return self._finish(state, "report")

    def run_all(self, trade_date: str | None = None) -> DailyState:
        self.qc(trade_date)
        self.funnel()
        self.sentiment()
        self.analysis()
        self.risk()
        return self.report()

    def expire_pending_reports(self, timeout_minutes: int = 30) -> list[dict[str, Any]]:
        return self.repo.auto_downgrade_pending_reports(timeout_minutes)
