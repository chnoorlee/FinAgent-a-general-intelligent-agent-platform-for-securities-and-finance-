from __future__ import annotations

from datetime import date, timedelta

import pandas as pd

from finagent.protocol.signal import Direction, SignalObject, SignalType
from finagent.tools.technicals import technical_score


def generate_technical_signal(
    symbol: str, trade_date: date, frame: pd.DataFrame, sequence: int
) -> SignalObject:
    score, evidence = technical_score(frame)
    direction = Direction.LONG if score > 0 else Direction.NEUTRAL
    return SignalObject(
        signal_id=f"sig_{trade_date:%Y%m%d}_technical_{sequence:06d}",
        trade_date=trade_date,
        symbol=symbol,
        signal_type=SignalType.TECHNICAL,
        producer_agent="technical_t0",
        score=score,
        confidence=0.75 if score > 0 else 0.40,
        direction=direction,
        horizon_days=20,
        evidence=evidence,
        expires_at=trade_date + timedelta(days=30),
    )
