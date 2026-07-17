from __future__ import annotations

import json
from typing import Any

import pandas as pd
from pydantic import BaseModel, Field

from finagent.harness.llm import LLMClient


class MacroOutput(BaseModel):
    market_regime: str
    temperature: float = Field(ge=-1, le=1)
    industry_top5: list[str] = Field(max_length=5)
    industry_bottom5: list[str] = Field(max_length=5)
    style_preference: str
    rotation_signal: str


def analyze_market(metrics: pd.DataFrame) -> dict[str, Any]:
    if metrics.empty:
        return {
            "market_regime": "unknown",
            "temperature": 0.0,
            "industry_top5": [],
            "industry_bottom5": [],
            "style_preference": "neutral",
            "rotation_signal": "insufficient_data",
        }
    industry = metrics.groupby("industry")["mom_20d"].mean().sort_values(ascending=False)
    temperature = float(metrics.mom_20d.mean())
    return {
        "market_regime": "risk_on"
        if temperature > 0.02
        else "risk_off"
        if temperature < -0.02
        else "range",
        "temperature": round(temperature, 6),
        "industry_top5": industry.head(5).index.tolist(),
        "industry_bottom5": industry.tail(5).index.tolist(),
        "style_preference": "momentum" if temperature > 0 else "defensive",
        "rotation_signal": "dispersion_high"
        if float(industry.std()) > 0.03
        else "dispersion_normal",
    }


class MacroAgent:
    def __init__(self, llm: LLMClient):
        self.llm = llm

    def analyze(self, *, trace_id: str, metrics: pd.DataFrame) -> dict[str, Any]:
        fallback = analyze_market(metrics)
        industry = (
            metrics.groupby("industry")["mom_20d"].mean().to_dict() if not metrics.empty else {}
        )
        prompt = (
            "你是机构策略师。只解释给定预计算市场数据，输出market_regime,temperature,"
            "industry_top5,industry_bottom5,style_preference,rotation_signal JSON。\n"
            + json.dumps(
                {"cross_section_mean": fallback["temperature"], "industry_momentum": industry},
                ensure_ascii=False,
            )
        )
        output = self.llm.complete_json(
            trace_id=trace_id,
            agent_name="macro_t2",
            prompt=prompt,
            schema=MacroOutput,
            tier="T2",
            fallback=lambda: fallback,
        )
        return output.model_dump()
