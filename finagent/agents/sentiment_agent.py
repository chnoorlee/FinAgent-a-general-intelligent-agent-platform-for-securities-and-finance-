from __future__ import annotations

import json
from datetime import date, timedelta
from typing import Any

from pydantic import BaseModel, Field, RootModel

from finagent.harness.llm import LLMClient
from finagent.protocol.signal import Direction, SignalObject, SignalType

MAJOR_NEGATIVE = ("立案调查", "重大诉讼", "退市风险", "处罚")
NEGATIVE = MAJOR_NEGATIVE + ("减持", "下修", "亏损", "违约")
POSITIVE = ("预增", "订单", "中标", "回购", "增长", "改善", "政策")


class NewsEvent(BaseModel):
    news_id: str
    event_type: str
    sentiment: int = Field(ge=-2, le=2)
    impact: int = Field(ge=0, le=3)
    is_major_negative: bool = False
    title_ref: str = ""


class NewsEvents(RootModel[list[NewsEvent]]):
    pass


class EventReview(BaseModel):
    confirmed: bool
    severity: int = Field(ge=0, le=3)
    reason: str


def analyze_sentiment(
    symbol: str, trade_date: date, news: list[dict[str, Any]], sequence: int
) -> tuple[SignalObject, bool, list[dict[str, Any]]]:
    events: list[dict[str, Any]] = []
    total = 0
    major_negative = False
    for item in news:
        text = f"{item.get('title', '')} {item.get('summary', '')}"
        negative_hits = [term for term in NEGATIVE if term in text]
        positive_hits = [term for term in POSITIVE if term in text]
        value = max(-2, min(2, len(positive_hits) - len(negative_hits)))
        impact = 3 if any(term in text for term in MAJOR_NEGATIVE) else min(2, abs(value))
        major_negative = major_negative or (impact == 3 and value < 0)
        total += value
        events.append(
            {
                "news_id": item.get("news_id"),
                "event_type": "重大风险" if impact == 3 else "一般事件",
                "sentiment": value,
                "impact": impact,
                "title_ref": item.get("title"),
            }
        )
    score = max(-1.0, min(1.0, total / max(2 * len(news), 1)))
    signal = SignalObject(
        signal_id=f"sig_{trade_date:%Y%m%d}_sentiment_{sequence:06d}",
        trade_date=trade_date,
        symbol=symbol,
        signal_type=SignalType.SENTIMENT,
        producer_agent="sentiment_rule_fallback",
        score=score,
        confidence=min(0.9, 0.4 + len(news) * 0.08),
        direction=Direction.SHORT
        if score < -0.2
        else Direction.LONG
        if score > 0.2
        else Direction.NEUTRAL,
        horizon_days=5,
        evidence={
            "news_count": len(news),
            "major_negative": str(major_negative).lower(),
            "event_ids": ",".join(str(item.get("news_id")) for item in news[:5]),
        },
        expires_at=trade_date + timedelta(days=7),
    )
    return signal, major_negative, events


class SentimentAgent:
    def __init__(self, llm: LLMClient):
        self.llm = llm

    def analyze(
        self,
        *,
        trace_id: str,
        symbol: str,
        trade_date: date,
        news: list[dict[str, Any]],
        sequence: int,
    ) -> tuple[SignalObject, bool, list[dict[str, Any]]]:
        fallback_signal, fallback_major, fallback_events = analyze_sentiment(
            symbol, trade_date, news, sequence
        )
        fallback_payload = [
            {
                "news_id": str(event.get("news_id") or "unknown"),
                "event_type": event["event_type"],
                "sentiment": event["sentiment"],
                "impact": event["impact"],
                "is_major_negative": event["impact"] == 3 and event["sentiment"] < 0,
                "title_ref": str(event.get("title_ref") or ""),
            }
            for event in fallback_events
        ]
        prompt = (
            "你是机构事件驱动研究员。只依据输入新闻输出JSON数组，不得引入外部事实。"
            "字段: news_id,event_type,sentiment(-2..2),impact(0..3),is_major_negative,title_ref。\n"
            + json.dumps({"symbol": symbol, "news": news}, ensure_ascii=False, default=str)
        )
        parsed = self.llm.complete_json(
            trace_id=trace_id,
            agent_name="sentiment_t1",
            prompt=prompt,
            schema=NewsEvents,
            tier="T1",
            fallback=lambda: fallback_payload,
        )
        events = [item.model_dump() for item in parsed.root]
        confirmed_major = False
        for event in events:
            if event["impact"] != 3 and not event["is_major_negative"]:
                continue
            review_prompt = (
                "只根据该事件判断重大负面是否确认。输出confirmed,severity(0..3),reason JSON。\n"
                + json.dumps(event, ensure_ascii=False)
            )
            review = self.llm.complete_json(
                trace_id=trace_id,
                agent_name="event_review_t2",
                prompt=review_prompt,
                schema=EventReview,
                tier="T2",
                fallback=lambda event=event: {
                    "confirmed": bool(event["is_major_negative"]),
                    "severity": int(event["impact"]),
                    "reason": "规则关键词复核降级",
                },
            )
            confirmed_major = confirmed_major or (review.confirmed and review.severity == 3)
        total = sum(event["sentiment"] for event in events)
        score = max(-1.0, min(1.0, total / max(2 * len(events), 1)))
        signal = fallback_signal.model_copy(
            update={
                "score": score,
                "direction": Direction.SHORT
                if score < -0.2
                else Direction.LONG
                if score > 0.2
                else Direction.NEUTRAL,
                "producer_agent": "sentiment_t1"
                if self.llm.settings.mode == "live"
                else "sentiment_rule_fallback",
                "evidence": {
                    "news_count": len(events),
                    "major_negative": str(confirmed_major or fallback_major).lower(),
                    "event_ids": ",".join(event["news_id"] for event in events[:5]),
                },
            }
        )
        return signal, confirmed_major or fallback_major, events
