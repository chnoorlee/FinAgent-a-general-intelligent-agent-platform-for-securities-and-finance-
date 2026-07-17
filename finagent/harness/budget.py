from __future__ import annotations

import json
import uuid
from collections import defaultdict
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock

import yaml


class KillSwitchEngaged(RuntimeError):
    pass


class BudgetExceeded(RuntimeError):
    pass


class KillSwitch:
    def __init__(self, path: str | Path = ".kill_switch"):
        self.path = Path(path)

    @property
    def engaged(self) -> bool:
        return self.path.exists()

    def check(self) -> None:
        if self.engaged:
            raise KillSwitchEngaged(f"kill switch engaged: {self.path}")

    def engage(self, reason: str) -> None:
        payload = {
            "event_id": "kill_" + uuid.uuid4().hex,
            "engaged_at": datetime.now(UTC).isoformat(),
            "reason": reason.strip(),
        }
        self.path.write_text(
            json.dumps(payload, ensure_ascii=False, sort_keys=True) + "\n",
            encoding="utf-8",
        )

    def clear(self) -> None:
        self.path.unlink(missing_ok=True)


class BudgetManager:
    def __init__(self, config_path: str | Path = "config/budget.yaml"):
        self.config = yaml.safe_load(Path(config_path).read_text(encoding="utf-8"))
        self._usage: dict[tuple[str, str], dict[str, int]] = defaultdict(
            lambda: {"calls": 0, "tokens": 0}
        )
        self._lock = Lock()

    def limits(self, agent_name: str) -> dict[str, int]:
        default = self.config.get("defaults", {})
        agent = self.config.get("agents", {}).get(agent_name, {})
        return {
            "daily_calls": int(agent.get("daily_calls", default.get("daily_calls", 0))),
            "daily_tokens": int(agent.get("daily_tokens", default.get("daily_tokens", 0))),
        }

    def reserve(self, agent_name: str, now: datetime | None = None) -> None:
        """Atomically reserve an LLM call before any external request is sent."""
        day = (now or datetime.now(UTC)).date().isoformat()
        key = (day, agent_name)
        limits = self.limits(agent_name)
        with self._lock:
            usage = self._usage[key]
            candidate_calls = usage["calls"] + 1
            if candidate_calls > limits["daily_calls"]:
                raise BudgetExceeded(f"{agent_name} daily call budget exceeded")
            if usage["tokens"] >= limits["daily_tokens"]:
                raise BudgetExceeded(f"{agent_name} daily token budget exceeded")
            usage["calls"] = candidate_calls

    def record_tokens(self, agent_name: str, tokens: int, now: datetime | None = None) -> bool:
        """Record actual response usage and report whether the token cap remains intact."""
        day = (now or datetime.now(UTC)).date().isoformat()
        key = (day, agent_name)
        limits = self.limits(agent_name)
        with self._lock:
            self._usage[key]["tokens"] += max(tokens, 0)
            return self._usage[key]["tokens"] <= limits["daily_tokens"]

    def consume(self, agent_name: str, tokens: int = 0, now: datetime | None = None) -> None:
        """Compatibility helper for deterministic tasks that reserve and settle together."""
        self.reserve(agent_name, now)
        if not self.record_tokens(agent_name, tokens, now):
            raise BudgetExceeded(f"{agent_name} daily token budget exceeded")

    def usage(self, agent_name: str, now: datetime | None = None) -> dict[str, int]:
        day = (now or datetime.now(UTC)).date().isoformat()
        with self._lock:
            return dict(self._usage[(day, agent_name)])
