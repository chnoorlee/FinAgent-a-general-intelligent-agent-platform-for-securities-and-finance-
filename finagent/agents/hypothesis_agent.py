from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime

from pydantic import BaseModel, Field

from finagent.agents.observers import AnomalyCard
from finagent.harness.llm import LLMClient


class HypothesisOutput(BaseModel):
    target: str
    direction: str = Field(pattern="^(正|负)$")
    window_days: int = Field(gt=0, le=252)
    falsify_condition: str
    economic_logic: str = Field(min_length=5, max_length=150)


class HypothesisRecord(BaseModel):
    hyp_id: str
    card_id: str
    target: str
    direction: str
    window_days: int
    falsify_condition: str
    economic_logic: str
    status: str
    reject_reason: str | None = None
    created_at: str


class HypothesisAgent:
    def __init__(self, llm: LLMClient):
        self.llm = llm

    def propose(self, trace_id: str, card: AnomalyCard) -> HypothesisRecord:
        fallback = {
            "target": "未来20日行业中性超额收益",
            "direction": "正",
            "window_days": 20,
            "falsify_condition": "样本外IC低于0.03或分年符号不稳定",
            "economic_logic": "信息扩散与机构调仓存在摩擦，行业内价格动量可能在短中期延续",
        }
        output = self.llm.complete_json(
            trace_id=trace_id,
            agent_name="research_t2",
            prompt=(
                "把异常卡片转成可证伪假设，只输出target,direction,window_days,"
                "falsify_condition,economic_logic JSON；无经济逻辑必须拒绝。\n"
                + json.dumps(card.model_dump(), ensure_ascii=False)
            ),
            schema=HypothesisOutput,
            tier="T2",
            fallback=lambda: fallback,
        )
        return HypothesisRecord(
            hyp_id="hyp_" + uuid.uuid4().hex[:16],
            card_id=card.card_id,
            **output.model_dump(),
            status="pending",
            created_at=datetime.now(UTC).isoformat(),
        )
