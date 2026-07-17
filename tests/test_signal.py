from datetime import date

import pytest
from pydantic import ValidationError

from finagent.protocol.signal import SignalObject, batch_validate


def valid_payload():
    return {
        "signal_id": "sig_20260714_technical_000001",
        "trade_date": "2026-07-14",
        "symbol": "600519",
        "signal_type": "technical",
        "producer_agent": "test",
        "score": 0.5,
        "confidence": 0.8,
        "direction": "long",
        "horizon_days": 20,
        "evidence": {"mom_20d": 0.12},
        "expires_at": "2026-08-14",
    }


def test_signal_round_trip():
    signal = SignalObject.model_validate(valid_payload())
    restored = SignalObject.from_db_row({"payload": signal.model_dump_json()})
    assert restored == signal
    assert len(signal.evidence_hash) == 64


@pytest.mark.parametrize(
    "field,value",
    [
        ("score", 1.1),
        ("confidence", -0.1),
        ("symbol", "AAPL"),
        ("signal_id", "bad"),
        ("evidence", {}),
        ("expires_at", date(2026, 7, 14)),
    ],
)
def test_invalid_signal(field, value):
    payload = valid_payload()
    payload[field] = value
    with pytest.raises(ValidationError):
        SignalObject.model_validate(payload)


def test_batch_validate_collects_rejections():
    good = valid_payload()
    bad = valid_payload() | {"score": 9}
    valid, rejected = batch_validate([good, bad])
    assert len(valid) == 1
    assert len(rejected) == 1
