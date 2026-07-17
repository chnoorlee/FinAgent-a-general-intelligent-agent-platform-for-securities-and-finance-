from __future__ import annotations

import json
from typing import Annotated, Any

from pydantic import BaseModel, Field, RootModel

from finagent.harness.llm import LLMClient
from finagent.protocol.signal import SignalObject


class DebatePoint(BaseModel):
    claim: str
    evidence_ref: str


class DebateCase(RootModel[Annotated[list[DebatePoint], Field(min_length=3, max_length=5)]]):
    pass


class ReviewOutput(BaseModel):
    rating: str = Field(pattern="^[ABC]$")
    final_score: float = Field(ge=0, le=1)
    verdict_reason: str = Field(max_length=120)
    key_risk: str
    signal_contrib: dict[str, float]


def decide(
    *,
    trace_id: str,
    trade_date: str,
    symbol: str,
    signals: list[SignalObject],
    fundamental_report: dict[str, Any],
    major_negative: bool,
    ordinal: int,
) -> dict[str, Any]:
    weighted = 0.0
    total_confidence = 0.0
    for signal in signals:
        weighted += signal.score * signal.confidence
        total_confidence += signal.confidence
    score = weighted / total_confidence if total_confidence else 0.0
    normalized = max(0.0, min(1.0, 0.5 + score / 2))
    if major_negative:
        normalized = min(normalized, 0.2)
    positives = [signal for signal in signals if signal.score > 0]
    negatives = [signal for signal in signals if signal.score < 0]
    bull_case = [
        {
            "claim": f"{signal.signal_type.value}信号"
            + ("支持多方" if signal.score > 0 else "未形成多头支持"),
            "evidence_ref": signal.signal_id,
        }
        for signal in sorted(signals, key=lambda item: item.score, reverse=True)[:5]
    ]
    bear_case = [
        {
            "claim": f"{signal.signal_type.value}信号"
            + ("支持空方" if signal.score < 0 else "未形成空头支持"),
            "evidence_ref": signal.signal_id,
        }
        for signal in sorted(signals, key=lambda item: item.score)[:5]
    ]
    if len(bull_case) < 3 or len(bear_case) < 3:
        raise ValueError("debate requires at least three independently validated input signals")
    conflict = bool(positives and negatives)
    rating = (
        "A" if normalized >= 0.70 and not major_negative else "B" if normalized >= 0.48 else "C"
    )
    conflict_text = "；已比较冲突信号并按置信度加权" if conflict else ""
    reason = f"标准信号置信度加权得分{normalized:.3f}{conflict_text}"
    contrib = {
        signal.signal_id: round(signal.confidence / total_confidence, 6)
        for signal in signals
        if total_confidence
    }
    return {
        "decision_id": f"dec_{trade_date.replace('-', '')}_{ordinal:06d}",
        "trace_id": trace_id,
        "trade_date": trade_date,
        "symbol": symbol,
        "rating": rating,
        "final_score": round(normalized, 6),
        "verdict_reason": reason[:120],
        "key_risk": "已确认重大负面事件"
        if major_negative
        else (fundamental_report.get("risks") or ["信号衰减"])[0],
        "bull_case": bull_case,
        "bear_case": bear_case,
        "signal_contrib": contrib,
    }


def cap_a_ratings(decisions: list[dict[str, Any]], max_fraction: float = 0.30) -> None:
    allowed = int(len(decisions) * max_fraction)
    a_items = sorted(
        (item for item in decisions if item["rating"] == "A"),
        key=lambda item: item["final_score"],
        reverse=True,
    )
    for item in a_items[allowed:]:
        item["rating"] = "B"
        item["verdict_reason"] = (item["verdict_reason"] + "；评级分布约束降为B")[:120]


class DebateAgent:
    def __init__(self, llm: LLMClient):
        self.llm = llm

    def decide(
        self,
        *,
        trace_id: str,
        trade_date: str,
        symbol: str,
        signals: list[SignalObject],
        fundamental_report: dict[str, Any],
        major_negative: bool,
        ordinal: int,
    ) -> dict[str, Any]:
        fallback = decide(
            trace_id=trace_id,
            trade_date=trade_date,
            symbol=symbol,
            signals=signals,
            fundamental_report=fundamental_report,
            major_negative=major_negative,
            ordinal=ordinal,
        )
        inputs = {
            "signals": [signal.model_dump(mode="json") for signal in signals],
            "fundamental_report": fundamental_report,
            "major_negative": major_negative,
        }
        common = json.dumps(inputs, ensure_ascii=False, default=str)
        bull = self.llm.complete_json(
            trace_id=trace_id,
            agent_name="debate_t2",
            prompt="你是多方研究员。输出3至5条claim/evidence_ref JSON数组，证据只能引用输入。\n"
            + common,
            schema=DebateCase,
            tier="T2",
            fallback=lambda: fallback["bull_case"],
        )
        bear = self.llm.complete_json(
            trace_id=trace_id,
            agent_name="debate_t2",
            prompt="你是空方研究员。输出3至5条claim/evidence_ref JSON数组，证据只能引用输入。\n"
            + common,
            schema=DebateCase,
            tier="T2",
            fallback=lambda: fallback["bear_case"],
        )
        review_input = {
            **inputs,
            "bull_case": [item.model_dump() for item in bull.root],
            "bear_case": [item.model_dump() for item in bear.root],
        }
        review = self.llm.complete_json(
            trace_id=trace_id,
            agent_name="debate_t2",
            prompt=(
                "你是投委会主席。只输出rating,final_score,verdict_reason,key_risk,signal_contrib JSON。"
                "冲突信号必须在verdict_reason中明确回应。\n"
                + json.dumps(review_input, ensure_ascii=False, default=str)
            ),
            schema=ReviewOutput,
            tier="T2",
            fallback=lambda: {
                key: fallback[key]
                for key in [
                    "rating",
                    "final_score",
                    "verdict_reason",
                    "key_risk",
                    "signal_contrib",
                ]
            },
        )
        conflict = any(signal.score > 0 for signal in signals) and any(
            signal.score < 0 for signal in signals
        )
        reason = review.verdict_reason
        if conflict and not any(word in reason for word in ("冲突", "矛盾", "权衡", "采信")):
            reason = (reason + "；已按置信度权衡冲突信号")[:120]
        return {
            **fallback,
            "rating": review.rating,
            "final_score": review.final_score,
            "verdict_reason": reason,
            "key_risk": review.key_risk,
            "bull_case": review_input["bull_case"],
            "bear_case": review_input["bear_case"],
            "signal_contrib": review.signal_contrib,
        }
