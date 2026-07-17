from __future__ import annotations

import hashlib
import hmac
import json
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlparse

import httpx

from finagent.config import Settings
from finagent.execution.adapter import (
    BrokerAccountNotFoundError,
    BrokerAuthenticationError,
    BrokerError,
    BrokerOrderNotFoundError,
    BrokerQuoteNotFoundError,
    BrokerRejectedError,
    BrokerTransientError,
    BrokerUncertainStateError,
)
from finagent.execution.fingerprint import broker_adapter_source_hash
from finagent.execution.models import (
    BrokerAccountSnapshot,
    BrokerOrderSnapshot,
    BrokerQuoteSnapshot,
    BrokerWebhookEvent,
    LiveOrderRequest,
)


def _canonical_json(value: Any) -> bytes:
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    ).encode("utf-8")


class SignedHttpBrokerAdapter:
    """HTTPS/HMAC adapter for a separately audited broker execution gateway."""

    def __init__(
        self,
        settings: Settings,
        *,
        client: httpx.Client | None = None,
        now: Callable[[], datetime] | None = None,
        sleep: Callable[[float], None] = time.sleep,
        allow_insecure_test_url: bool = False,
    ):
        if not settings.broker_gateway_url:
            raise ValueError("FINAGENT_BROKER_GATEWAY_URL is required")
        parsed = urlparse(settings.broker_gateway_url)
        if parsed.scheme != "https" and not allow_insecure_test_url:
            raise ValueError("broker gateway URL must use HTTPS")
        if not settings.broker_gateway_api_key or not settings.broker_gateway_api_secret:
            raise ValueError("broker gateway API credentials are required")
        if not settings.broker_webhook_secret:
            raise ValueError("broker webhook secret is required")
        if settings.broker_adapter_name in {"", "none", "mock"}:
            raise ValueError("an audited broker adapter name is required")
        if not settings.broker_adapter_code_hash:
            raise ValueError("an audited broker adapter code hash is required")
        runtime_code_hash = broker_adapter_source_hash()
        if settings.broker_adapter_code_hash != runtime_code_hash:
            raise ValueError(
                "configured broker adapter hash does not match the installed execution code"
            )
        self.settings = settings
        self.base_url = settings.broker_gateway_url.rstrip("/")
        self._api_key = settings.broker_gateway_api_key.get_secret_value()
        self._api_secret = settings.broker_gateway_api_secret.get_secret_value().encode("utf-8")
        self._webhook_secret = settings.broker_webhook_secret.get_secret_value().encode("utf-8")
        self._client = client or httpx.Client(
            timeout=settings.broker_gateway_timeout_seconds,
            follow_redirects=False,
        )
        self._now = now or (lambda: datetime.now(UTC))
        self._sleep = sleep
        self._code_hash = runtime_code_hash

    @property
    def name(self) -> str:
        return self.settings.broker_adapter_name

    @property
    def code_hash(self) -> str:
        return self._code_hash

    def _signed_headers(
        self,
        method: str,
        path: str,
        body: bytes,
        idempotency_key: str,
    ) -> dict[str, str]:
        timestamp = str(int(self._now().timestamp()))
        body_hash = hashlib.sha256(body).hexdigest()
        material = "\n".join([timestamp, method.upper(), path, body_hash, idempotency_key]).encode(
            "utf-8"
        )
        signature = hmac.new(self._api_secret, material, hashlib.sha256).hexdigest()
        return {
            "Content-Type": "application/json",
            "X-FinAgent-Key": self._api_key,
            "X-FinAgent-Timestamp": timestamp,
            "X-FinAgent-Signature": signature,
            "Idempotency-Key": idempotency_key,
        }

    def _request_once(
        self,
        method: str,
        path: str,
        *,
        payload: dict[str, Any] | None,
        idempotency_key: str,
    ) -> BrokerOrderSnapshot:
        body = _canonical_json(payload) if payload is not None else b""
        headers = self._signed_headers(method, path, body, idempotency_key)
        try:
            response = self._client.request(
                method,
                self.base_url + path,
                content=body or None,
                headers=headers,
            )
        except (httpx.TimeoutException, httpx.NetworkError) as exc:
            raise BrokerTransientError(f"broker transport failure: {type(exc).__name__}") from exc
        if response.status_code in {401, 403}:
            raise BrokerAuthenticationError("broker gateway authentication failed")
        if response.status_code == 404:
            raise BrokerOrderNotFoundError("broker order not found")
        if response.status_code in {409, 422}:
            detail = response.text[:500]
            raise BrokerRejectedError(f"broker rejected request: {detail}")
        if response.status_code == 429 or response.status_code >= 500:
            raise BrokerTransientError(f"broker gateway unavailable: HTTP {response.status_code}")
        if not 200 <= response.status_code < 300:
            raise BrokerError(f"unexpected broker response: HTTP {response.status_code}")
        try:
            return BrokerOrderSnapshot.model_validate(response.json())
        except (ValueError, json.JSONDecodeError) as exc:
            raise BrokerError("broker response violated the order schema") from exc

    def _query_with_retry(self, client_order_id: str) -> BrokerOrderSnapshot:
        path = f"/v1/orders/{client_order_id}"
        for attempt in range(self.settings.broker_gateway_max_retries + 1):
            try:
                return self._request_once(
                    "GET",
                    path,
                    payload=None,
                    idempotency_key=client_order_id,
                )
            except BrokerTransientError:
                if attempt >= self.settings.broker_gateway_max_retries:
                    raise
                self._sleep(min(0.25 * (2**attempt), 1.0))
        raise AssertionError("unreachable retry loop")

    def get_account(self, account_id: str) -> BrokerAccountSnapshot:
        path = f"/v1/accounts/{account_id}"
        for attempt in range(self.settings.broker_gateway_max_retries + 1):
            body = b""
            headers = self._signed_headers("GET", path, body, account_id)
            try:
                response = self._client.request(
                    "GET",
                    self.base_url + path,
                    headers=headers,
                )
            except (httpx.TimeoutException, httpx.NetworkError) as exc:
                if attempt >= self.settings.broker_gateway_max_retries:
                    raise BrokerTransientError(
                        f"broker account transport failure: {type(exc).__name__}"
                    ) from exc
                self._sleep(min(0.25 * (2**attempt), 1.0))
                continue
            if response.status_code in {401, 403}:
                raise BrokerAuthenticationError("broker gateway authentication failed")
            if response.status_code == 404:
                raise BrokerAccountNotFoundError("broker account not found")
            if response.status_code == 429 or response.status_code >= 500:
                if attempt >= self.settings.broker_gateway_max_retries:
                    raise BrokerTransientError(
                        f"broker gateway unavailable: HTTP {response.status_code}"
                    )
                self._sleep(min(0.25 * (2**attempt), 1.0))
                continue
            if not 200 <= response.status_code < 300:
                raise BrokerError(
                    f"unexpected broker account response: HTTP {response.status_code}"
                )
            try:
                return BrokerAccountSnapshot.model_validate(response.json())
            except (ValueError, json.JSONDecodeError) as exc:
                raise BrokerError("broker account response violated schema") from exc
        raise AssertionError("unreachable retry loop")

    def get_quote(self, symbol: str) -> BrokerQuoteSnapshot:
        path = f"/v1/quotes/{symbol}"
        for attempt in range(self.settings.broker_gateway_max_retries + 1):
            body = b""
            headers = self._signed_headers("GET", path, body, symbol)
            try:
                response = self._client.request(
                    "GET",
                    self.base_url + path,
                    headers=headers,
                )
            except (httpx.TimeoutException, httpx.NetworkError) as exc:
                if attempt >= self.settings.broker_gateway_max_retries:
                    raise BrokerTransientError(
                        f"broker quote transport failure: {type(exc).__name__}"
                    ) from exc
                self._sleep(min(0.25 * (2**attempt), 1.0))
                continue
            if response.status_code in {401, 403}:
                raise BrokerAuthenticationError("broker gateway authentication failed")
            if response.status_code == 404:
                raise BrokerQuoteNotFoundError("broker quote not found")
            if response.status_code == 429 or response.status_code >= 500:
                if attempt >= self.settings.broker_gateway_max_retries:
                    raise BrokerTransientError(
                        f"broker gateway unavailable: HTTP {response.status_code}"
                    )
                self._sleep(min(0.25 * (2**attempt), 1.0))
                continue
            if not 200 <= response.status_code < 300:
                raise BrokerError(f"unexpected broker quote response: HTTP {response.status_code}")
            try:
                return BrokerQuoteSnapshot.model_validate(response.json())
            except (ValueError, json.JSONDecodeError) as exc:
                raise BrokerError("broker quote response violated schema") from exc
        raise AssertionError("unreachable retry loop")

    def submit_order(self, order: LiveOrderRequest) -> BrokerOrderSnapshot:
        path = "/v1/orders"
        payload = order.model_dump(mode="json")
        last_error: BrokerTransientError | None = None
        for attempt in range(self.settings.broker_gateway_max_retries + 1):
            try:
                return self._request_once(
                    "POST",
                    path,
                    payload=payload,
                    idempotency_key=order.client_order_id,
                )
            except BrokerTransientError as exc:
                last_error = exc
                try:
                    return self._query_with_retry(order.client_order_id)
                except (BrokerOrderNotFoundError, BrokerTransientError):
                    if attempt >= self.settings.broker_gateway_max_retries:
                        break
                    self._sleep(min(0.25 * (2**attempt), 1.0))
        raise BrokerUncertainStateError(
            "order submission outcome is unknown; reconciliation is required"
        ) from last_error

    def get_order(self, client_order_id: str) -> BrokerOrderSnapshot:
        return self._query_with_retry(client_order_id)

    def cancel_order(self, client_order_id: str) -> BrokerOrderSnapshot:
        path = f"/v1/orders/{client_order_id}/cancel"
        key = f"cancel:{client_order_id}"
        last_error: BrokerTransientError | None = None
        for attempt in range(self.settings.broker_gateway_max_retries + 1):
            try:
                return self._request_once(
                    "POST",
                    path,
                    payload={"client_order_id": client_order_id},
                    idempotency_key=key,
                )
            except BrokerTransientError as exc:
                last_error = exc
                try:
                    return self._query_with_retry(client_order_id)
                except (BrokerOrderNotFoundError, BrokerTransientError):
                    if attempt >= self.settings.broker_gateway_max_retries:
                        break
                    self._sleep(min(0.25 * (2**attempt), 1.0))
        raise BrokerUncertainStateError(
            "order cancellation outcome is unknown; reconciliation is required"
        ) from last_error

    def verify_webhook(self, headers: dict[str, str], body: bytes) -> BrokerWebhookEvent:
        normalized = {key.lower(): value for key, value in headers.items()}
        timestamp_text = normalized.get("x-finagent-timestamp", "")
        signature = normalized.get("x-finagent-signature", "")
        try:
            timestamp = int(timestamp_text)
        except ValueError as exc:
            raise BrokerAuthenticationError("invalid broker webhook timestamp") from exc
        skew = abs(int(self._now().timestamp()) - timestamp)
        if skew > self.settings.broker_webhook_max_skew_seconds:
            raise BrokerAuthenticationError("stale broker webhook")
        expected = hmac.new(
            self._webhook_secret,
            timestamp_text.encode("ascii") + b"." + body,
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(signature, expected):
            raise BrokerAuthenticationError("invalid broker webhook signature")
        try:
            return BrokerWebhookEvent.model_validate_json(body)
        except ValueError as exc:
            raise BrokerError("broker webhook violated the event schema") from exc
