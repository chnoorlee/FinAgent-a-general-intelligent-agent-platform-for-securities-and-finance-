from __future__ import annotations

import hashlib
import json
import re
from datetime import date
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, Field, field_validator, model_validator


class SignalType(StrEnum):
    PRICE_VOLUME = "price_volume"
    TECHNICAL = "technical"
    FUNDAMENTAL = "fundamental"
    SENTIMENT = "sentiment"
    MACRO = "macro"


class Direction(StrEnum):
    LONG = "long"
    SHORT = "short"
    NEUTRAL = "neutral"


class SignalObject(BaseModel):
    signal_id: str
    trade_date: date
    symbol: str
    signal_type: SignalType
    producer_agent: str
    score: float = Field(ge=-1, le=1)
    confidence: float = Field(ge=0, le=1)
    direction: Direction
    horizon_days: int = Field(gt=0, le=252)
    evidence: dict[str, int | float | str]
    expires_at: date

    @field_validator("signal_id")
    @classmethod
    def valid_id(cls, value: str) -> str:
        if not re.fullmatch(r"sig_\d{8}_[a-z_]+_\d{6}", value):
            raise ValueError("signal_id must match sig_YYYYMMDD_type_######")
        return value

    @field_validator("symbol")
    @classmethod
    def valid_symbol(cls, value: str) -> str:
        if not re.fullmatch(r"\d{6}", value):
            raise ValueError("symbol must contain exactly six digits")
        return value

    @field_validator("evidence")
    @classmethod
    def evidence_required(cls, value: dict[str, Any]) -> dict[str, Any]:
        if not value:
            raise ValueError("evidence must not be empty")
        return value

    @model_validator(mode="after")
    def expiry_after_signal(self) -> SignalObject:
        if self.expires_at <= self.trade_date:
            raise ValueError("expires_at must be after trade_date")
        return self

    @property
    def evidence_hash(self) -> str:
        raw = json.dumps(self.evidence, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(raw.encode()).hexdigest()

    def to_db_row(self) -> tuple[Any, ...]:
        return (
            self.signal_id,
            self.trade_date.isoformat(),
            self.symbol,
            self.score,
            None,
            self.evidence_hash,
            self.model_dump_json(),
        )

    @classmethod
    def from_db_row(cls, row: dict[str, Any]) -> SignalObject:
        payload = row.get("payload")
        if not payload:
            raise ValueError("database row does not contain full SignalObject payload")
        return cls.model_validate_json(payload)


def batch_validate(
    items: list[dict[str, Any] | SignalObject],
) -> tuple[list[SignalObject], list[str]]:
    valid: list[SignalObject] = []
    rejected: list[str] = []
    for index, item in enumerate(items):
        try:
            valid.append(
                item if isinstance(item, SignalObject) else SignalObject.model_validate(item)
            )
        except Exception as exc:
            rejected.append(f"item[{index}]: {exc}")
    return valid, rejected
