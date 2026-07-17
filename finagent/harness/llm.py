from __future__ import annotations

import json
import time
from collections.abc import Callable
from typing import Any, Literal, TypeVar

import httpx
from pydantic import BaseModel

from finagent.config import Settings
from finagent.harness.budget import BudgetExceeded, BudgetManager, KillSwitch
from finagent.harness.trace import TraceLogger

T = TypeVar("T", bound=BaseModel)


class LLMClient:
    def __init__(
        self,
        settings: Settings,
        tracer: TraceLogger,
        budgets: BudgetManager,
        kill_switch: KillSwitch,
    ):
        self.settings = settings
        self.tracer = tracer
        self.budgets = budgets
        self.kill_switch = kill_switch

    def complete_text(
        self,
        *,
        trace_id: str,
        agent_name: str,
        prompt: str,
        tier: Literal["T1", "T2"] = "T1",
        fallback: Callable[[], str] | None = None,
    ) -> str:
        self.kill_switch.check()
        model = self.settings.deepseek_t1_model if tier == "T1" else self.settings.deepseek_t2_model
        if self.settings.mode != "demo" and not self.settings.deepseek_api_key:
            raise RuntimeError("DEEPSEEK_API_KEY is required in live mode")
        try:
            self.budgets.reserve(agent_name)
        except BudgetExceeded as exc:
            self.tracer.log(
                trace_id=trace_id,
                agent_name=agent_name,
                event_type="budget",
                status="exceeded",
                outputs={"reason": str(exc), "action": "rule_fallback" if fallback else "skip"},
            )
            if fallback is None:
                raise
            value = fallback()
            self.tracer.log(
                trace_id=trace_id,
                agent_name=agent_name,
                event_type="llm",
                status="budget_fallback",
                model="deterministic-rule",
                inputs=prompt,
                outputs=value,
            )
            return value
        if self.settings.mode == "demo":
            if fallback is None:
                raise RuntimeError("demo LLM calls require a deterministic fallback")
            value = fallback()
            self.tracer.log(
                trace_id=trace_id,
                agent_name=agent_name,
                event_type="llm",
                status="fallback",
                model="deterministic-rule",
                inputs=prompt,
                outputs=value,
            )
            return value
        started = time.perf_counter()
        try:
            response = httpx.post(
                f"{self.settings.deepseek_base_url.rstrip('/')}/chat/completions",
                headers={"Authorization": f"Bearer {self.settings.deepseek_api_key}"},
                json={
                    "model": model,
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": 0,
                    "response_format": {"type": "json_object"},
                },
                timeout=90,
            )
            response.raise_for_status()
            body = response.json()
        except Exception as exc:
            self.tracer.log(
                trace_id=trace_id,
                agent_name=agent_name,
                event_type="llm",
                status="error",
                model=model,
                inputs=prompt,
                outputs={"error": type(exc).__name__, "message": str(exc)},
                latency_ms=int((time.perf_counter() - started) * 1000),
            )
            if fallback is None:
                raise
            value = fallback()
            self.tracer.log(
                trace_id=trace_id,
                agent_name=agent_name,
                event_type="llm",
                status="service_fallback",
                model="deterministic-rule",
                inputs=prompt,
                outputs=value,
            )
            return value
        usage = body.get("usage", {})
        prompt_tokens = int(usage.get("prompt_tokens", 0))
        completion_tokens = int(usage.get("completion_tokens", 0))
        within_budget = self.budgets.record_tokens(agent_name, prompt_tokens + completion_tokens)
        if not within_budget:
            self.tracer.log(
                trace_id=trace_id,
                agent_name=agent_name,
                event_type="budget",
                status="exhausted",
                outputs={"usage": self.budgets.usage(agent_name), "action": "block_next_call"},
            )
        content = body["choices"][0]["message"]["content"]
        self.tracer.log(
            trace_id=trace_id,
            agent_name=agent_name,
            event_type="llm",
            status="ok",
            model=model,
            inputs=prompt,
            outputs=content,
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            latency_ms=int((time.perf_counter() - started) * 1000),
        )
        return content

    def complete_json(
        self,
        *,
        trace_id: str,
        agent_name: str,
        prompt: str,
        schema: type[T],
        tier: Literal["T1", "T2"] = "T1",
        fallback: Callable[[], Any],
    ) -> T:
        last_error: Exception | None = None
        for attempt in range(2):
            raw = self.complete_text(
                trace_id=trace_id,
                agent_name=agent_name,
                prompt=prompt
                if attempt == 0
                else prompt + "\n上次输出未通过Schema，请只输出合法JSON。",
                tier=tier,
                fallback=lambda: json.dumps(fallback(), ensure_ascii=False),
            )
            try:
                return schema.model_validate_json(raw)
            except Exception as exc:
                last_error = exc
                if self.settings.mode == "demo":
                    break
        self.tracer.log(
            trace_id=trace_id,
            agent_name=agent_name,
            event_type="schema",
            status="degraded",
            outputs={"error": str(last_error)},
        )
        return schema.model_validate(fallback())
