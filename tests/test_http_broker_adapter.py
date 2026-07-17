from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, datetime
from decimal import Decimal

import httpx
import pytest

from finagent.config import Settings
from finagent.execution.adapter import BrokerAuthenticationError
from finagent.execution.fingerprint import broker_adapter_source_hash
from finagent.execution.http_adapter import SignedHttpBrokerAdapter
from finagent.execution.models import (
    BrokerOrderSnapshot,
    BrokerWebhookEvent,
    LiveOrderRequest,
    OrderStatus,
)

NOW = datetime(2026, 7, 17, 1, 2, 3, tzinfo=UTC)
ADAPTER_HASH = broker_adapter_source_hash()


def _settings(**updates) -> Settings:
    values = {
        "mode": "live",
        "allow_live_trading": True,
        "broker_adapter_name": "signed-http-gateway",
        "broker_adapter_code_hash": ADAPTER_HASH,
        "broker_gateway_url": "https://broker.example.test",
        "broker_gateway_api_key": "public-key-12345",
        "broker_gateway_api_secret": "api-secret-1234567890",
        "broker_webhook_secret": "webhook-secret-123456",
        "broker_gateway_max_retries": 0,
    }
    values.update(updates)
    return Settings(**values)


def _order() -> LiveOrderRequest:
    return LiveOrderRequest(
        client_order_id="live_" + "1" * 32,
        account_id="acct-live",
        symbol="600519",
        side="buy",
        quantity=500,
        limit_price=Decimal("100.12"),
        source_decision_id="dec-live",
        capital_scope_hash="b" * 64,
        submitted_at=NOW,
    )


def _snapshot(client_order_id: str) -> dict[str, object]:
    return {
        "client_order_id": client_order_id,
        "broker_order_id": "broker-001",
        "status": "accepted",
        "requested_quantity": 500,
        "filled_quantity": 0,
        "average_fill_price": None,
        "sequence": 1,
        "broker_timestamp": NOW.isoformat(),
        "rejection_reason": None,
    }


def test_submit_uses_stable_idempotency_and_valid_request_signature() -> None:
    order = _order()

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "POST"
        assert request.url.path == "/v1/orders"
        assert request.headers["Idempotency-Key"] == order.client_order_id
        body = request.content
        timestamp = request.headers["X-FinAgent-Timestamp"]
        material = "\n".join(
            [
                timestamp,
                "POST",
                "/v1/orders",
                hashlib.sha256(body).hexdigest(),
                order.client_order_id,
            ]
        ).encode()
        expected = hmac.new(b"api-secret-1234567890", material, hashlib.sha256).hexdigest()
        assert hmac.compare_digest(request.headers["X-FinAgent-Signature"], expected)
        assert request.headers["X-FinAgent-Key"] == "public-key-12345"
        assert json.loads(body)["quantity"] == 500
        return httpx.Response(201, json=_snapshot(order.client_order_id))

    adapter = SignedHttpBrokerAdapter(
        _settings(),
        client=httpx.Client(transport=httpx.MockTransport(handler)),
        now=lambda: NOW,
        sleep=lambda _: None,
    )

    result = adapter.submit_order(order)

    assert result.status == OrderStatus.ACCEPTED
    assert result.client_order_id == order.client_order_id


def test_timeout_after_submit_recovers_by_client_order_id() -> None:
    order = _order()
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.method)
        if request.method == "POST":
            raise httpx.ReadTimeout("response lost", request=request)
        return httpx.Response(200, json=_snapshot(order.client_order_id))

    adapter = SignedHttpBrokerAdapter(
        _settings(),
        client=httpx.Client(transport=httpx.MockTransport(handler)),
        now=lambda: NOW,
        sleep=lambda _: None,
    )

    result = adapter.submit_order(order)

    assert result.status == OrderStatus.ACCEPTED
    assert calls == ["POST", "GET"]


def test_account_snapshot_is_read_from_the_signed_gateway() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        assert request.url.path == "/v1/accounts/acct-live"
        timestamp = request.headers["X-FinAgent-Timestamp"]
        material = "\n".join(
            [
                timestamp,
                "GET",
                "/v1/accounts/acct-live",
                hashlib.sha256(b"").hexdigest(),
                "acct-live",
            ]
        ).encode()
        expected = hmac.new(b"api-secret-1234567890", material, hashlib.sha256).hexdigest()
        assert hmac.compare_digest(request.headers["X-FinAgent-Signature"], expected)
        return httpx.Response(
            200,
            json={
                "account_id": "acct-live",
                "cash": "9000000",
                "buying_power": "8500000",
                "equity": "10000000",
                "day_start_equity": "10100000",
                "open_order_notional": "120000",
                "open_order_count": 2,
                "today_order_count": 4,
                "today_turnover_notional": "360000",
                "positions": [{"symbol": "600519", "quantity": 100, "market_value": "10000"}],
                "sequence": 9,
                "broker_timestamp": NOW.isoformat(),
            },
        )

    adapter = SignedHttpBrokerAdapter(
        _settings(),
        client=httpx.Client(transport=httpx.MockTransport(handler)),
        now=lambda: NOW,
        sleep=lambda _: None,
    )

    account = adapter.get_account("acct-live")

    assert account.equity == Decimal("10000000")
    assert account.positions[0].quantity == 100


def test_quote_snapshot_is_read_from_the_signed_gateway() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        assert request.url.path == "/v1/quotes/600519"
        timestamp = request.headers["X-FinAgent-Timestamp"]
        material = "\n".join(
            [
                timestamp,
                "GET",
                "/v1/quotes/600519",
                hashlib.sha256(b"").hexdigest(),
                "600519",
            ]
        ).encode()
        expected = hmac.new(b"api-secret-1234567890", material, hashlib.sha256).hexdigest()
        assert hmac.compare_digest(request.headers["X-FinAgent-Signature"], expected)
        return httpx.Response(
            200,
            json={
                "symbol": "600519",
                "last_price": "100.00",
                "previous_close": "99.00",
                "upper_limit": "108.90",
                "lower_limit": "89.10",
                "halted": False,
                "is_st": False,
                "market_phase": "continuous",
                "trading_date": NOW.date().isoformat(),
                "sequence": 88,
                "broker_timestamp": NOW.isoformat(),
            },
        )

    adapter = SignedHttpBrokerAdapter(
        _settings(),
        client=httpx.Client(transport=httpx.MockTransport(handler)),
        now=lambda: NOW,
        sleep=lambda _: None,
    )

    quote = adapter.get_quote("600519")

    assert quote.last_price == Decimal("100")
    assert quote.sequence == 88


def test_webhook_signature_timestamp_and_schema_are_verified() -> None:
    event = BrokerWebhookEvent(
        event_id="event-001",
        snapshot=BrokerOrderSnapshot.model_validate(_snapshot(_order().client_order_id)),
    )
    body = event.model_dump_json().encode()
    timestamp = str(int(NOW.timestamp()))
    signature = hmac.new(
        b"webhook-secret-123456",
        timestamp.encode() + b"." + body,
        hashlib.sha256,
    ).hexdigest()
    adapter = SignedHttpBrokerAdapter(
        _settings(),
        client=httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500))),
        now=lambda: NOW,
        sleep=lambda _: None,
    )

    verified = adapter.verify_webhook(
        {
            "X-FinAgent-Timestamp": timestamp,
            "X-FinAgent-Signature": signature,
        },
        body,
    )
    assert verified.event_id == "event-001"

    with pytest.raises(BrokerAuthenticationError, match="signature"):
        adapter.verify_webhook(
            {
                "X-FinAgent-Timestamp": timestamp,
                "X-FinAgent-Signature": "0" * 64,
            },
            body,
        )
    stale_timestamp = str(int(NOW.timestamp()) - 1_000)
    stale_signature = hmac.new(
        b"webhook-secret-123456",
        stale_timestamp.encode() + b"." + body,
        hashlib.sha256,
    ).hexdigest()
    with pytest.raises(BrokerAuthenticationError, match="stale"):
        adapter.verify_webhook(
            {
                "X-FinAgent-Timestamp": stale_timestamp,
                "X-FinAgent-Signature": stale_signature,
            },
            body,
        )


def test_live_configuration_refuses_plaintext_gateway_and_invalid_buy_lot() -> None:
    with pytest.raises(ValueError, match="HTTPS"):
        _settings(broker_gateway_url="http://broker.example.test")
    with pytest.raises(ValueError, match="multiple of 100"):
        LiveOrderRequest(
            **{
                **_order().model_dump(),
                "quantity": 101,
            }
        )
    sell = LiveOrderRequest(
        **{
            **_order().model_dump(),
            "side": "sell",
            "quantity": 101,
        }
    )
    assert sell.quantity == 101

    with pytest.raises(ValueError, match="does not match the installed execution code"):
        SignedHttpBrokerAdapter(_settings(broker_adapter_code_hash="f" * 64))
