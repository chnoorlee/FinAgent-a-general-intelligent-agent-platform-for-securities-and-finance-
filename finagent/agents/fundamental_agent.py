from __future__ import annotations

import json
from datetime import date, timedelta
from typing import Any

from pydantic import BaseModel, Field

from finagent.harness.llm import LLMClient
from finagent.protocol.signal import Direction, SignalObject, SignalType
from finagent.tools.fundamental import growth_quality_metrics


class FundamentalOutput(BaseModel):
    growth_quality: float = Field(ge=-2, le=2)
    valuation_view: float = Field(ge=-2, le=2)
    risks: list[str]
    highlights: list[str]
    rating: float = Field(ge=-2, le=2)
    one_line_reason: str = Field(max_length=60)


def analyze_fundamental(
    symbol: str, trade_date: date, rows: list[dict[str, Any]], sequence: int
) -> tuple[SignalObject, dict[str, Any]]:
    metrics = growth_quality_metrics(rows)
    score = 0.0
    score += 0.35 if (metrics["roe"] or 0) > 0.08 else -0.15
    score += 0.25 if (metrics["rev_growth"] or 0) > 0 else -0.20
    score += 0.25 if (metrics["ocf_to_profit"] or 0) > 0.8 else -0.20
    score += 0.15 if (metrics["debt_ratio"] or 1) < 0.70 else -0.25
    score = max(-1.0, min(1.0, score))
    report = {
        "growth_quality": round(score, 4),
        "valuation_view": 0.0,
        "risks": [] if score >= 0 else ["质量指标未达到规则阈值"],
        "highlights": [key for key, value in metrics.items() if value is not None and value > 0],
        "rating": round(score, 4),
        "one_line_reason": "基于PIT可见财报的质量与增长规则评分",
        "metrics": metrics,
        "pit_is_estimated": bool(rows and rows[0].get("is_estimated")),
    }
    signal = SignalObject(
        signal_id=f"sig_{trade_date:%Y%m%d}_fundamental_{sequence:06d}",
        trade_date=trade_date,
        symbol=symbol,
        signal_type=SignalType.FUNDAMENTAL,
        producer_agent="fundamental_rule_fallback",
        score=score,
        confidence=0.65 if rows else 0.2,
        direction=Direction.LONG
        if score > 0.2
        else Direction.SHORT
        if score < -0.2
        else Direction.NEUTRAL,
        horizon_days=60,
        evidence={
            key: "null" if value is None else round(value, 6) for key, value in metrics.items()
        },
        expires_at=trade_date + timedelta(days=90),
    )
    return signal, report


class FundamentalAgent:
    def __init__(self, llm: LLMClient):
        self.llm = llm

    def analyze(
        self,
        *,
        trace_id: str,
        symbol: str,
        trade_date: date,
        rows: list[dict[str, Any]],
        sequence: int,
    ) -> tuple[SignalObject, dict[str, Any]]:
        fallback_signal, fallback_report = analyze_fundamental(symbol, trade_date, rows, sequence)
        fallback_output = {
            key: fallback_report[key]
            for key in [
                "growth_quality",
                "valuation_view",
                "risks",
                "highlights",
                "rating",
                "one_line_reason",
            ]
        }
        fallback_output["rating"] = float(fallback_output["rating"]) * 2
        fallback_output["growth_quality"] = float(fallback_output["growth_quality"]) * 2
        prompt = (
            "你是机构行业研究员。数值均已预计算，只解释不得自行取数。"
            "只输出growth_quality,valuation_view,risks,highlights,rating,one_line_reason JSON。\n"
            + json.dumps(
                {"symbol": symbol, "pit_financial": rows, "metrics": fallback_report["metrics"]},
                ensure_ascii=False,
                default=str,
            )
        )
        output = self.llm.complete_json(
            trace_id=trace_id,
            agent_name="fundamental_t2",
            prompt=prompt,
            schema=FundamentalOutput,
            tier="T2",
            fallback=lambda: fallback_output,
        )
        report = output.model_dump()
        report["metrics"] = fallback_report["metrics"]
        report["pit_is_estimated"] = fallback_report["pit_is_estimated"]
        score = max(-1.0, min(1.0, output.rating / 2))
        signal = fallback_signal.model_copy(
            update={
                "score": score,
                "producer_agent": "fundamental_t2"
                if self.llm.settings.mode == "live"
                else "fundamental_rule_fallback",
                "direction": Direction.LONG
                if score > 0.2
                else Direction.SHORT
                if score < -0.2
                else Direction.NEUTRAL,
            }
        )
        return signal, report
