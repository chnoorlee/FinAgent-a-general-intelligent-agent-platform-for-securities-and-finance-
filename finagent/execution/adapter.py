from __future__ import annotations

from typing import Protocol, runtime_checkable

from finagent.execution.models import (
    BrokerAccountSnapshot,
    BrokerOrderSnapshot,
    BrokerQuoteSnapshot,
    BrokerWebhookEvent,
    LiveOrderRequest,
)


class BrokerError(RuntimeError):
    """Base class for broker integration failures."""


class BrokerTransientError(BrokerError):
    """A retriable transport or gateway failure."""


class BrokerAuthenticationError(BrokerError):
    """Broker gateway rejected authentication or request signing."""


class BrokerRejectedError(BrokerError):
    """Broker definitively rejected the order request."""


class BrokerResourceNotFoundError(BrokerError):
    """The requested broker-side resource does not exist."""


class BrokerOrderNotFoundError(BrokerResourceNotFoundError):
    """No broker order exists for the supplied idempotency key."""


class BrokerAccountNotFoundError(BrokerResourceNotFoundError):
    """The requested trading account does not exist."""


class BrokerQuoteNotFoundError(BrokerResourceNotFoundError):
    """The requested security quote is unavailable."""


class BrokerUncertainStateError(BrokerError):
    """Submission may have reached the broker but its final state is unknown."""


@runtime_checkable
class BrokerAdapter(Protocol):
    """Auditable synchronous contract implemented by each production broker gateway."""

    @property
    def name(self) -> str: ...

    @property
    def code_hash(self) -> str: ...

    def get_account(self, account_id: str) -> BrokerAccountSnapshot: ...

    def get_quote(self, symbol: str) -> BrokerQuoteSnapshot: ...

    def submit_order(self, order: LiveOrderRequest) -> BrokerOrderSnapshot: ...

    def get_order(self, client_order_id: str) -> BrokerOrderSnapshot: ...

    def cancel_order(self, client_order_id: str) -> BrokerOrderSnapshot: ...

    def verify_webhook(self, headers: dict[str, str], body: bytes) -> BrokerWebhookEvent: ...
