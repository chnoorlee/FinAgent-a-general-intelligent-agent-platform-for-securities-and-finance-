from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from enum import StrEnum

from pydantic import BaseModel, Field, model_validator


class OrderSide(StrEnum):
    BUY = "buy"
    SELL = "sell"


class OrderStatus(StrEnum):
    CREATED = "created"
    SUBMITTING = "submitting"
    ACCEPTED = "accepted"
    PARTIALLY_FILLED = "partially_filled"
    FILLED = "filled"
    CANCEL_PENDING = "cancel_pending"
    CANCELED = "canceled"
    REJECTED = "rejected"
    UNKNOWN = "unknown"


class MarketPhase(StrEnum):
    PREOPEN = "preopen"
    CONTINUOUS = "continuous"
    LUNCH_BREAK = "lunch_break"
    CLOSING_AUCTION = "closing_auction"
    CLOSED = "closed"


TERMINAL_STATUSES = {
    OrderStatus.FILLED,
    OrderStatus.CANCELED,
    OrderStatus.REJECTED,
}

ALLOWED_TRANSITIONS: dict[OrderStatus, set[OrderStatus]] = {
    OrderStatus.CREATED: {OrderStatus.SUBMITTING, OrderStatus.REJECTED},
    OrderStatus.SUBMITTING: {
        OrderStatus.ACCEPTED,
        OrderStatus.PARTIALLY_FILLED,
        OrderStatus.FILLED,
        OrderStatus.REJECTED,
        OrderStatus.CANCEL_PENDING,
        OrderStatus.CANCELED,
        OrderStatus.UNKNOWN,
    },
    OrderStatus.ACCEPTED: {
        OrderStatus.PARTIALLY_FILLED,
        OrderStatus.FILLED,
        OrderStatus.CANCEL_PENDING,
        OrderStatus.CANCELED,
        OrderStatus.UNKNOWN,
    },
    OrderStatus.PARTIALLY_FILLED: {
        OrderStatus.PARTIALLY_FILLED,
        OrderStatus.FILLED,
        OrderStatus.CANCEL_PENDING,
        OrderStatus.CANCELED,
        OrderStatus.UNKNOWN,
    },
    OrderStatus.CANCEL_PENDING: {
        OrderStatus.PARTIALLY_FILLED,
        OrderStatus.FILLED,
        OrderStatus.CANCELED,
        OrderStatus.UNKNOWN,
    },
    OrderStatus.UNKNOWN: {
        OrderStatus.ACCEPTED,
        OrderStatus.PARTIALLY_FILLED,
        OrderStatus.FILLED,
        OrderStatus.CANCEL_PENDING,
        OrderStatus.CANCELED,
        OrderStatus.REJECTED,
        OrderStatus.UNKNOWN,
    },
    OrderStatus.FILLED: set(),
    OrderStatus.CANCELED: set(),
    OrderStatus.REJECTED: set(),
}


def assert_transition(current: OrderStatus, target: OrderStatus) -> None:
    if target == current:
        return
    if target not in ALLOWED_TRANSITIONS[current]:
        raise ValueError(f"invalid live-order transition: {current.value}->{target.value}")


class LiveOrderRequest(BaseModel):
    client_order_id: str = Field(pattern=r"^live_[0-9a-f]{32}$")
    account_id: str = Field(min_length=1, max_length=64)
    symbol: str = Field(pattern=r"^\d{6}$")
    side: OrderSide
    order_type: str = Field(default="limit", pattern=r"^limit$")
    quantity: int = Field(gt=0)
    limit_price: Decimal = Field(gt=0, decimal_places=6)
    source_decision_id: str = Field(min_length=1, max_length=191)
    capital_scope_hash: str = Field(pattern=r"^[0-9a-f]{64}$")
    submitted_at: datetime

    @model_validator(mode="after")
    def a_share_board_lot(self) -> LiveOrderRequest:
        if self.side == OrderSide.BUY and self.quantity % 100:
            raise ValueError("A-share buy quantity must be a multiple of 100")
        return self


class BrokerOrderSnapshot(BaseModel):
    client_order_id: str = Field(pattern=r"^live_[0-9a-f]{32}$")
    broker_order_id: str | None = Field(default=None, max_length=191)
    status: OrderStatus
    requested_quantity: int = Field(gt=0)
    filled_quantity: int = Field(ge=0)
    average_fill_price: Decimal | None = Field(default=None, ge=0, decimal_places=6)
    sequence: int = Field(ge=0)
    broker_timestamp: datetime
    rejection_reason: str | None = Field(default=None, max_length=2_000)

    @model_validator(mode="after")
    def quantity_and_status_consistent(self) -> BrokerOrderSnapshot:
        if self.broker_timestamp.tzinfo is None:
            raise ValueError("broker timestamp must include a timezone")
        if self.filled_quantity > self.requested_quantity:
            raise ValueError("filled quantity cannot exceed requested quantity")
        if self.status == OrderStatus.FILLED and self.filled_quantity != self.requested_quantity:
            raise ValueError("filled status requires the full requested quantity")
        if self.status == OrderStatus.PARTIALLY_FILLED and not (
            0 < self.filled_quantity < self.requested_quantity
        ):
            raise ValueError("partially_filled requires a strict partial quantity")
        if self.filled_quantity and self.average_fill_price is None:
            raise ValueError("filled quantity requires average_fill_price")
        return self


class BrokerWebhookEvent(BaseModel):
    event_id: str = Field(min_length=1, max_length=191)
    snapshot: BrokerOrderSnapshot


class BrokerQuoteSnapshot(BaseModel):
    symbol: str = Field(pattern=r"^\d{6}$")
    last_price: Decimal = Field(gt=0, decimal_places=6)
    previous_close: Decimal = Field(gt=0, decimal_places=6)
    upper_limit: Decimal = Field(gt=0, decimal_places=6)
    lower_limit: Decimal = Field(gt=0, decimal_places=6)
    halted: bool
    is_st: bool
    market_phase: MarketPhase
    trading_date: date
    sequence: int = Field(ge=0)
    broker_timestamp: datetime

    @model_validator(mode="after")
    def price_band_and_timestamp_are_valid(self) -> BrokerQuoteSnapshot:
        if self.broker_timestamp.tzinfo is None:
            raise ValueError("broker quote timestamp must include a timezone")
        if self.lower_limit > self.upper_limit:
            raise ValueError("broker quote lower limit cannot exceed upper limit")
        if not self.lower_limit <= self.last_price <= self.upper_limit:
            raise ValueError("broker last price must be inside the exchange price limits")
        return self


class BrokerPosition(BaseModel):
    symbol: str = Field(pattern=r"^\d{6}$")
    quantity: int = Field(ge=0)
    market_value: Decimal = Field(ge=0, decimal_places=6)


class BrokerAccountSnapshot(BaseModel):
    account_id: str = Field(min_length=1, max_length=64)
    cash: Decimal = Field(ge=0, decimal_places=6)
    buying_power: Decimal = Field(ge=0, decimal_places=6)
    equity: Decimal = Field(gt=0, decimal_places=6)
    day_start_equity: Decimal = Field(gt=0, decimal_places=6)
    open_order_notional: Decimal = Field(ge=0, decimal_places=6)
    open_order_count: int = Field(ge=0)
    today_order_count: int = Field(ge=0)
    today_turnover_notional: Decimal = Field(ge=0, decimal_places=6)
    positions: list[BrokerPosition]
    sequence: int = Field(ge=0)
    broker_timestamp: datetime

    @model_validator(mode="after")
    def timestamp_is_aware(self) -> BrokerAccountSnapshot:
        if self.broker_timestamp.tzinfo is None:
            raise ValueError("broker account timestamp must include a timezone")
        if (self.open_order_count == 0) != (self.open_order_notional == 0):
            raise ValueError("open order count and notional must both be zero or both be positive")
        if (self.today_order_count == 0) != (self.today_turnover_notional == 0):
            raise ValueError("daily order count and turnover must both be zero or both be positive")
        return self
