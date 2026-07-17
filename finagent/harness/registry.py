from __future__ import annotations

import time
from collections import defaultdict, deque
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from dataclasses import dataclass
from threading import Lock
from typing import Any, Literal

from finagent.harness.budget import KillSwitch
from finagent.harness.trace import TraceLogger

Permission = Literal["read", "write", "sandbox"]


@dataclass(frozen=True)
class ToolSpec:
    name: str
    permission: Permission
    rate_limit: int
    timeout: float
    function: Callable[..., Any]


class ToolRegistry:
    def __init__(self):
        self._tools: dict[str, ToolSpec] = {}
        self._calls: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def register(
        self, name: str, permission: Permission = "read", rate_limit: int = 60, timeout: float = 30
    ) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
        def decorator(function: Callable[..., Any]) -> Callable[..., Any]:
            if name in self._tools:
                raise ValueError(f"tool already registered: {name}")
            self._tools[name] = ToolSpec(name, permission, rate_limit, timeout, function)
            return function

        return decorator

    def execute(
        self,
        name: str,
        *args: Any,
        trace_id: str,
        tracer: TraceLogger,
        kill_switch: KillSwitch,
        allow_write: bool = False,
        allow_sandbox: bool = False,
        **kwargs: Any,
    ) -> Any:
        kill_switch.check()
        if name not in self._tools:
            tracer.log(
                trace_id=trace_id,
                agent_name=name,
                event_type="tool",
                status="rejected",
                inputs={"args": args, "kwargs": kwargs},
                outputs={"reason": "unregistered"},
            )
            raise PermissionError(f"unregistered tool access rejected: {name}")
        spec = self._tools[name]
        if spec.permission == "write" and not allow_write:
            tracer.log(
                trace_id=trace_id,
                agent_name=name,
                event_type="tool",
                status="rejected",
                inputs={"args": args, "kwargs": kwargs},
                outputs={"reason": "write_permission_not_granted"},
            )
            raise PermissionError(f"write permission not granted for tool: {name}")
        if spec.permission == "sandbox" and not allow_sandbox:
            tracer.log(
                trace_id=trace_id,
                agent_name=name,
                event_type="tool",
                status="rejected",
                inputs={"args": args, "kwargs": kwargs},
                outputs={"reason": "sandbox_permission_not_granted"},
            )
            raise PermissionError(f"sandbox permission not granted for tool: {name}")
        now = time.monotonic()
        with self._lock:
            bucket = self._calls[name]
            while bucket and now - bucket[0] >= 60:
                bucket.popleft()
            if len(bucket) >= spec.rate_limit:
                tracer.log(
                    trace_id=trace_id,
                    agent_name=name,
                    event_type="tool",
                    status="rejected",
                    inputs={"args": args, "kwargs": kwargs},
                    outputs={"reason": "rate_limit_exceeded"},
                )
                raise RuntimeError(f"tool rate limit exceeded: {name}")
            bucket.append(now)
        started = time.perf_counter()
        pool = ThreadPoolExecutor(max_workers=1)
        try:
            result = pool.submit(spec.function, *args, **kwargs).result(timeout=spec.timeout)
        except TimeoutError as exc:
            pool.shutdown(wait=False, cancel_futures=True)
            tracer.log(
                trace_id=trace_id,
                agent_name=name,
                event_type="tool",
                status="timeout",
                inputs={"args": args, "kwargs": kwargs},
                latency_ms=int((time.perf_counter() - started) * 1000),
            )
            raise TimeoutError(f"tool timed out after {spec.timeout}s: {name}") from exc
        except Exception as exc:
            pool.shutdown(wait=False, cancel_futures=True)
            tracer.log(
                trace_id=trace_id,
                agent_name=name,
                event_type="tool",
                status="error",
                inputs={"args": args, "kwargs": kwargs},
                outputs={"error": type(exc).__name__, "message": str(exc)},
                latency_ms=int((time.perf_counter() - started) * 1000),
            )
            raise
        else:
            pool.shutdown(wait=True)
        tracer.log(
            trace_id=trace_id,
            agent_name=name,
            event_type="tool",
            status="ok",
            inputs={"args": args, "kwargs": kwargs},
            outputs=result,
            latency_ms=int((time.perf_counter() - started) * 1000),
        )
        return result

    def list_specs(self) -> list[ToolSpec]:
        return list(self._tools.values())


registry = ToolRegistry()
register_tool = registry.register
