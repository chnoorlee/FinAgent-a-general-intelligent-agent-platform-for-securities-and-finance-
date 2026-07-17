from __future__ import annotations

import hashlib
import json
import math
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from finagent.config import Settings
from finagent.execution.adapter import BrokerAdapter


def _canonical_hash(value: Any) -> str:
    payload = json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def _p95(values: list[float]) -> float:
    ordered = sorted(values)
    index = max(0, math.ceil(len(ordered) * 0.95) - 1)
    return round(ordered[index], 3)


def run_read_only_broker_probe(
    settings: Settings,
    adapter: BrokerAdapter,
    *,
    account_id: str,
    symbol: str,
    expected_host: str,
    samples: int = 3,
    now: Callable[[], datetime] | None = None,
    timer: Callable[[], float] = time.perf_counter,
) -> dict[str, Any]:
    """Probe only signed account/quote reads and emit a secret-free preflight artifact."""
    if not 1 <= samples <= 20:
        raise ValueError("broker probe samples must be between 1 and 20")
    if settings.mode != "live":
        raise PermissionError("broker probe requires live configuration")
    if settings.allow_live_trading:
        raise PermissionError("disable FINAGENT_ALLOW_LIVE_TRADING before a read-only probe")
    parsed = urlparse(settings.broker_gateway_url or "")
    actual_host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not actual_host:
        raise ValueError("broker probe requires an HTTPS gateway URL")
    if actual_host != expected_host.strip().lower():
        raise PermissionError("broker gateway host does not match --expected-host")
    if adapter.name != settings.broker_adapter_name or adapter.code_hash != (
        settings.broker_adapter_code_hash or ""
    ):
        raise PermissionError("runtime broker adapter identity does not match configuration")

    clock = now or (lambda: datetime.now(UTC))
    account_latencies: list[float] = []
    quote_latencies: list[float] = []
    account_sequences: list[int] = []
    quote_sequences: list[int] = []
    account_ages: list[float] = []
    quote_ages: list[float] = []
    account_hashes: list[str] = []
    quote_hashes: list[str] = []
    phases: list[str] = []
    checks: dict[str, bool] = {
        "https_gateway": True,
        "expected_host": True,
        "runtime_adapter_hash": True,
        "live_trading_disabled": True,
        "account_identity": True,
        "quote_identity": True,
        "account_freshness": True,
        "quote_freshness": True,
        "quote_trading_date": True,
        "account_sequence_monotonic": True,
        "quote_sequence_monotonic": True,
    }
    errors: list[dict[str, str]] = []

    for index in range(samples):
        try:
            started = timer()
            account = adapter.get_account(account_id)
            account_latencies.append((timer() - started) * 1_000)
            sampled_at = clock()
            account_age = (sampled_at - account.broker_timestamp.astimezone(UTC)).total_seconds()
            checks["account_identity"] &= account.account_id == account_id
            checks["account_freshness"] &= (
                -5 <= account_age <= settings.broker_account_max_age_seconds
            )
            account_sequences.append(account.sequence)
            account_ages.append(account_age)
            account_hashes.append(_canonical_hash(account.model_dump(mode="json")))
        except Exception as exc:  # artifact records a failed external contract without secrets
            checks["account_identity"] = False
            checks["account_freshness"] = False
            errors.append(
                {"sample": str(index), "operation": "get_account", "type": type(exc).__name__}
            )

        try:
            started = timer()
            quote = adapter.get_quote(symbol)
            quote_latencies.append((timer() - started) * 1_000)
            sampled_at = clock()
            quote_age = (sampled_at - quote.broker_timestamp.astimezone(UTC)).total_seconds()
            checks["quote_identity"] &= quote.symbol == symbol
            checks["quote_freshness"] &= -2 <= quote_age <= settings.broker_quote_max_age_seconds
            checks["quote_trading_date"] &= (
                quote.trading_date == sampled_at.astimezone(ZoneInfo(settings.timezone)).date()
            )
            quote_sequences.append(quote.sequence)
            quote_ages.append(quote_age)
            quote_hashes.append(_canonical_hash(quote.model_dump(mode="json")))
            phases.append(quote.market_phase.value)
        except Exception as exc:  # see account branch above
            checks["quote_identity"] = False
            checks["quote_freshness"] = False
            checks["quote_trading_date"] = False
            errors.append(
                {"sample": str(index), "operation": "get_quote", "type": type(exc).__name__}
            )

    checks["account_sequence_monotonic"] = bool(account_sequences) and account_sequences == sorted(
        account_sequences
    )
    checks["quote_sequence_monotonic"] = bool(quote_sequences) and quote_sequences == sorted(
        quote_sequences
    )
    generated_at = clock().astimezone(UTC).isoformat()
    return {
        "schema_version": 1,
        "evidence_kind": "broker_read_only_preflight",
        "capital_evidence": False,
        "read_only": True,
        "generated_at": generated_at,
        "gateway": {"scheme": parsed.scheme, "host": actual_host},
        "adapter": {"name": adapter.name, "source_hash": adapter.code_hash},
        "symbol": symbol,
        "sample_count": samples,
        "operations_invoked": ["get_account", "get_quote"],
        "checks": checks,
        "metrics": {
            "account_latency_ms_p95": _p95(account_latencies) if account_latencies else None,
            "quote_latency_ms_p95": _p95(quote_latencies) if quote_latencies else None,
            "account_age_seconds_max": round(max(account_ages), 3) if account_ages else None,
            "quote_age_seconds_max": round(max(quote_ages), 3) if quote_ages else None,
            "account_sequence_min": min(account_sequences) if account_sequences else None,
            "account_sequence_max": max(account_sequences) if account_sequences else None,
            "quote_sequence_min": min(quote_sequences) if quote_sequences else None,
            "quote_sequence_max": max(quote_sequences) if quote_sequences else None,
            "market_phases": sorted(set(phases)),
        },
        "snapshot_hashes": {"account": account_hashes, "quote": quote_hashes},
        "errors": errors,
        "passed": all(checks.values()) and not errors,
        "warning": "Read-only preflight is not broker_audit capital evidence and cannot enable trading.",
    }
