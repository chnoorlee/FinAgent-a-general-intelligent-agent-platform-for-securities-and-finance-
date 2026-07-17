from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from finagent.broker_probe import run_read_only_broker_probe
from finagent.config import Settings
from finagent.execution.fingerprint import broker_adapter_source_hash
from finagent.execution.models import (
    BrokerAccountSnapshot,
    BrokerQuoteSnapshot,
    MarketPhase,
)

NOW = datetime(2026, 7, 17, 1, 2, 3, tzinfo=UTC)


def _settings(**updates: object) -> Settings:
    values: dict[str, object] = {
        "mode": "live",
        "allow_live_trading": False,
        "broker_adapter_name": "signed-http-gateway",
        "broker_adapter_code_hash": broker_adapter_source_hash(),
        "broker_gateway_url": "https://sandbox-broker.example.test",
        "broker_gateway_api_key": "public-key-12345",
        "broker_gateway_api_secret": "api-secret-1234567890",
        "broker_webhook_secret": "webhook-secret-123456",
    }
    values.update(updates)
    return Settings(**values)


class ReadOnlyBroker:
    name = "signed-http-gateway"

    def __init__(
        self,
        *,
        age_seconds: int = 0,
        account_sequences: list[int] | None = None,
        quote_sequences: list[int] | None = None,
        code_hash: str | None = None,
    ) -> None:
        self._code_hash = code_hash or broker_adapter_source_hash()
        self.age_seconds = age_seconds
        self.account_sequences = account_sequences or [1, 2, 3]
        self.quote_sequences = quote_sequences or [11, 12, 13]
        self.account_reads = 0
        self.quote_reads = 0
        self.write_attempts = 0

    @property
    def code_hash(self) -> str:
        return self._code_hash

    def get_account(self, account_id: str) -> BrokerAccountSnapshot:
        sequence = self.account_sequences[self.account_reads]
        self.account_reads += 1
        return BrokerAccountSnapshot(
            account_id=account_id,
            cash=Decimal("9000000"),
            buying_power=Decimal("8500000"),
            equity=Decimal("10000000"),
            day_start_equity=Decimal("10000000"),
            open_order_notional=Decimal("0"),
            open_order_count=0,
            today_order_count=0,
            today_turnover_notional=Decimal("0"),
            positions=[],
            sequence=sequence,
            broker_timestamp=NOW - timedelta(seconds=self.age_seconds),
        )

    def get_quote(self, symbol: str) -> BrokerQuoteSnapshot:
        sequence = self.quote_sequences[self.quote_reads]
        self.quote_reads += 1
        return BrokerQuoteSnapshot(
            symbol=symbol,
            last_price=Decimal("100"),
            previous_close=Decimal("99"),
            upper_limit=Decimal("110"),
            lower_limit=Decimal("90"),
            halted=False,
            is_st=False,
            market_phase=MarketPhase.CONTINUOUS,
            trading_date=NOW.date(),
            sequence=sequence,
            broker_timestamp=NOW - timedelta(seconds=self.age_seconds),
        )

    def submit_order(self, order: object) -> None:
        self.write_attempts += 1
        raise AssertionError("read-only probe attempted submit_order")

    def get_order(self, client_order_id: str) -> None:
        self.write_attempts += 1
        raise AssertionError("read-only probe attempted get_order")

    def cancel_order(self, client_order_id: str) -> None:
        self.write_attempts += 1
        raise AssertionError("read-only probe attempted cancel_order")

    def verify_webhook(self, headers: dict[str, str], body: bytes) -> None:
        self.write_attempts += 1
        raise AssertionError("read-only probe attempted verify_webhook")


def test_probe_uses_only_account_and_quote_reads_and_redacts_values() -> None:
    adapter = ReadOnlyBroker()

    result = run_read_only_broker_probe(
        _settings(),
        adapter,
        account_id="acct-live-secret",
        symbol="600519",
        expected_host="sandbox-broker.example.test",
        samples=3,
        now=lambda: NOW,
    )

    assert result["passed"] is True
    assert result["read_only"] is True
    assert result["capital_evidence"] is False
    assert result["operations_invoked"] == ["get_account", "get_quote"]
    assert adapter.account_reads == 3
    assert adapter.quote_reads == 3
    assert adapter.write_attempts == 0
    assert len(result["snapshot_hashes"]["account"]) == 3
    assert "acct-live-secret" not in json.dumps(result)
    assert "9000000" not in json.dumps(result)


@pytest.mark.parametrize(
    ("settings", "expected_host", "message"),
    [
        (_settings(), "other.example.test", "expected-host"),
        (_settings(allow_live_trading=True), "sandbox-broker.example.test", "disable"),
        (
            _settings(broker_adapter_code_hash="f" * 64),
            "sandbox-broker.example.test",
            "identity",
        ),
    ],
)
def test_probe_refuses_unsafe_preconditions_before_any_network_read(
    settings: Settings,
    expected_host: str,
    message: str,
) -> None:
    adapter = ReadOnlyBroker()

    with pytest.raises(PermissionError, match=message):
        run_read_only_broker_probe(
            settings,
            adapter,
            account_id="acct-live",
            symbol="600519",
            expected_host=expected_host,
            now=lambda: NOW,
        )

    assert adapter.account_reads == 0
    assert adapter.quote_reads == 0
    assert adapter.write_attempts == 0


def test_probe_reports_stale_snapshots_without_promoting_them_to_evidence() -> None:
    adapter = ReadOnlyBroker(age_seconds=60)

    result = run_read_only_broker_probe(
        _settings(),
        adapter,
        account_id="acct-live",
        symbol="600519",
        expected_host="sandbox-broker.example.test",
        now=lambda: NOW,
    )

    assert result["passed"] is False
    assert result["checks"]["account_freshness"] is False
    assert result["checks"]["quote_freshness"] is False
    assert result["capital_evidence"] is False
    assert result["errors"] == []


def test_probe_detects_decreasing_broker_sequences() -> None:
    adapter = ReadOnlyBroker(account_sequences=[3, 2, 1], quote_sequences=[13, 12, 11])

    result = run_read_only_broker_probe(
        _settings(),
        adapter,
        account_id="acct-live",
        symbol="600519",
        expected_host="sandbox-broker.example.test",
        now=lambda: NOW,
    )

    assert result["passed"] is False
    assert result["checks"]["account_sequence_monotonic"] is False
    assert result["checks"]["quote_sequence_monotonic"] is False
    assert adapter.write_attempts == 0
