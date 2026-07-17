from __future__ import annotations

from collections import defaultdict
from typing import Any


def veto_reasons(item: dict[str, Any], min_amount: float = 50_000_000) -> list[str]:
    reasons: list[str] = []
    if float(item.get("amount_20d") or 0) < min_amount:
        reasons.append("20日均成交额低于5000万")
    if float(item.get("vol_percentile") or 0) > 0.99:
        reasons.append("20日波动率处于截面前1%")
    if item.get("major_negative"):
        reasons.append("已确认未消化重大负面事件")
    if item.get("halted"):
        reasons.append("停牌或当日无成交")
    if item.get("is_st"):
        reasons.append("ST风险警示")
    return reasons


def _capped_weights(scores: list[float], cap: float) -> list[float]:
    if not scores:
        return []
    capacity = len(scores) * cap
    target = min(1.0, capacity)
    weights = [0.0] * len(scores)
    active = set(range(len(scores)))
    remaining = target
    while active and remaining > 1e-12:
        total_score = sum(max(scores[i], 1e-9) for i in active)
        provisional = {i: remaining * max(scores[i], 1e-9) / total_score for i in active}
        capped = [i for i, value in provisional.items() if value >= cap - weights[i] - 1e-12]
        if not capped:
            for i, value in provisional.items():
                weights[i] += value
            remaining = 0
            break
        for i in capped:
            allocation = cap - weights[i]
            weights[i] += allocation
            remaining -= allocation
            active.remove(i)
    return weights


def build_portfolio(
    candidates: list[dict[str, Any]],
    *,
    top_n: int = 20,
    max_symbol_weight: float = 0.05,
    max_industry_weight: float = 0.20,
    min_amount: float = 50_000_000,
) -> dict[str, Any]:
    rank = {"A": 3, "B": 2, "C": 1}
    ordered = sorted(
        candidates,
        key=lambda item: (rank.get(item.get("rating"), 0), item.get("final_score", 0)),
        reverse=True,
    )
    selected: list[dict[str, Any]] = []
    vetoes: list[dict[str, Any]] = []
    industry_count: dict[str, int] = defaultdict(int)
    max_per_industry = max(1, int(max_industry_weight / max_symbol_weight + 1e-9))
    for item in ordered:
        reasons = veto_reasons(item, min_amount)
        industry = str(item.get("industry") or "未知")
        if not reasons and industry_count[industry] >= max_per_industry:
            reasons.append("行业权重将超过上限")
        if reasons:
            vetoes.append({"symbol": item["symbol"], "reasons": reasons})
            continue
        if len(selected) < top_n:
            selected.append(dict(item))
            industry_count[industry] += 1
    weights = _capped_weights([float(item["final_score"]) for item in selected], max_symbol_weight)
    for item, weight in zip(selected, weights, strict=True):
        item["weight"] = round(weight, 8)
    invested = sum(weights)
    industry_weights: dict[str, float] = defaultdict(float)
    for item in selected:
        industry_weights[item["industry"]] += item["weight"]
    if any(value > max_industry_weight + 1e-8 for value in industry_weights.values()):
        raise AssertionError("industry weight invariant violated")
    return {
        "positions": selected,
        "vetoes": vetoes,
        "cash_weight": round(1 - invested, 8),
        "industry_weights": {key: round(value, 8) for key, value in industry_weights.items()},
    }
