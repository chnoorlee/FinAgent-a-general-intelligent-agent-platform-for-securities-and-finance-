from __future__ import annotations

import json
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any

from finagent.db import Database


def _summary(value: Any, limit: int = 2000) -> str:
    if isinstance(value, str):
        text = value
    else:
        text = json.dumps(value, ensure_ascii=False, default=str, sort_keys=True)
    return text if len(text) <= limit else text[: limit - 14] + "...[truncated]"


class TraceLogger:
    def __init__(self, db: Database):
        self.db = db

    def log(
        self,
        *,
        trace_id: str,
        agent_name: str,
        event_type: str,
        status: str,
        inputs: Any = None,
        outputs: Any = None,
        model: str | None = None,
        prompt_tokens: int = 0,
        completion_tokens: int = 0,
        latency_ms: int = 0,
    ) -> None:
        self.db.execute(
            """INSERT INTO agent_trace_log
            (trace_id,agent_name,event_type,model,input_summary,output_summary,prompt_tokens,
             completion_tokens,latency_ms,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
            (
                trace_id,
                agent_name,
                event_type,
                model,
                _summary(inputs),
                _summary(outputs),
                prompt_tokens,
                completion_tokens,
                latency_ms,
                status,
                datetime.now(UTC).isoformat(),
            ),
        )

    @contextmanager
    def span(self, trace_id: str, agent_name: str, inputs: Any = None) -> Iterator[dict[str, Any]]:
        started = time.perf_counter()
        result: dict[str, Any] = {}
        try:
            yield result
        except Exception as exc:
            self.log(
                trace_id=trace_id,
                agent_name=agent_name,
                event_type="node",
                status="error",
                inputs=inputs,
                outputs={"error": type(exc).__name__, "message": str(exc)},
                latency_ms=int((time.perf_counter() - started) * 1000),
            )
            raise
        else:
            self.log(
                trace_id=trace_id,
                agent_name=agent_name,
                event_type="node",
                status="ok",
                inputs=inputs,
                outputs=result,
                latency_ms=int((time.perf_counter() - started) * 1000),
            )

    def replay(self, trace_id: str) -> list[dict[str, Any]]:
        return self.db.query(
            "SELECT * FROM agent_trace_log WHERE trace_id=? ORDER BY id", (trace_id,)
        )
