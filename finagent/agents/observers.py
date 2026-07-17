from __future__ import annotations

import json
import re
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pandas as pd
from pydantic import BaseModel, Field

from finagent.db import Database


class AnomalyCard(BaseModel):
    card_id: str
    observer: str
    anomaly_type: str
    scope: str
    description: str
    evidence: dict[str, Any]
    novelty_score: float = Field(ge=0, le=1)
    created_at: str
    dedup_status: str = "unique"


def _tokens(text: str) -> set[str]:
    return set(re.findall(r"[A-Za-z0-9_]+|[\u4e00-\u9fff]", text.lower()))


def text_similarity(left: str, right: str) -> float:
    a, b = _tokens(left), _tokens(right)
    return len(a & b) / len(a | b) if a | b else 1.0


def deduplicate(
    db: Database, cards: list[AnomalyCard], threshold: float = 0.8
) -> list[AnomalyCard]:
    historical = db.query(
        "SELECT description FROM agent_anomaly_card ORDER BY created_at DESC LIMIT 500"
    )
    unique: list[AnomalyCard] = []
    for card in cards:
        maximum = max(
            [text_similarity(card.description, str(item["description"])) for item in historical]
            + [text_similarity(card.description, item.description) for item in unique]
            + [0.0]
        )
        if maximum <= threshold:
            unique.append(card.model_copy(update={"novelty_score": 1 - maximum}))
    return unique


def observe_price_volume(metrics: pd.DataFrame, trade_date: str) -> list[AnomalyCard]:
    if metrics.empty:
        return []
    top = metrics.sort_values("mom_20d", ascending=False).head(max(3, len(metrics) // 20))
    evidence = {
        "top_count": len(top),
        "mean_mom_20d": round(float(top.mom_20d.mean()), 6),
        "industries": top.industry.value_counts().head(3).to_dict(),
    }
    return [
        AnomalyCard(
            card_id="card_" + uuid.uuid4().hex[:16],
            observer="price_volume_t0",
            anomaly_type="cross_section_momentum_cluster",
            scope="market",
            description=f"{trade_date} 强动量股票出现行业聚集，需检验未来20日超额收益",
            evidence=evidence,
            novelty_score=1.0,
            created_at=datetime.now(UTC).isoformat(),
        )
    ]


def observe_market_structure(metrics: pd.DataFrame, trade_date: str) -> list[AnomalyCard]:
    if metrics.empty:
        return []
    industry = metrics.groupby("industry").mom_20d.mean()
    dispersion = float(industry.std(ddof=0))
    return [
        AnomalyCard(
            card_id="card_" + uuid.uuid4().hex[:16],
            observer="market_structure_t0",
            anomaly_type="industry_dispersion",
            scope="industry",
            description=f"{trade_date} 行业20日动量离散度变化，检验行业轮动延续性",
            evidence={"industry_momentum_std": round(dispersion, 6)},
            novelty_score=1.0,
            created_at=datetime.now(UTC).isoformat(),
        )
    ]


def observe_fundamental(db: Database, trade_date: str) -> list[AnomalyCard]:
    """Scan only PIT-visible reports for growth, margin, and cash/profit divergence."""
    cutoff = (date.fromisoformat(trade_date) - timedelta(days=550)).isoformat()
    rows = db.query(
        """SELECT symbol,report_date,payload FROM sys_pit_financial
        WHERE visible_date<=? AND report_date>=? ORDER BY symbol,report_date DESC""",
        (trade_date, cutoff),
    )
    frame = pd.DataFrame(rows)
    if frame.empty:
        return []
    triggers: list[dict[str, Any]] = []
    for symbol, group in frame.groupby("symbol", sort=False):
        if len(group) < 5:
            continue
        payloads = [
            json.loads(value) if isinstance(value, str) else value for value in group.payload
        ]
        latest, prior_year = payloads[0], payloads[4]
        revenue = float(latest.get("revenue") or 0)
        old_revenue = float(prior_year.get("revenue") or 0)
        latest_margin = float(latest.get("gross_profit") or 0) / revenue if revenue else 0.0
        old_margin = (
            float(prior_year.get("gross_profit") or 0) / old_revenue if old_revenue else 0.0
        )
        profit = float(latest.get("net_profit") or 0)
        ocf_ratio = float(latest.get("ocf") or 0) / profit if profit else 0.0
        rev_yoy = revenue / old_revenue - 1 if old_revenue else 0.0
        if abs(rev_yoy) >= 0.10 or abs(latest_margin - old_margin) >= 0.03 or ocf_ratio < 0.5:
            triggers.append(
                {
                    "symbol": str(symbol),
                    "rev_yoy": round(rev_yoy, 6),
                    "gross_margin_change": round(latest_margin - old_margin, 6),
                    "ocf_to_profit": round(ocf_ratio, 6),
                }
            )
    if not triggers:
        return []
    return [
        AnomalyCard(
            card_id="card_" + uuid.uuid4().hex[:16],
            observer="fundamental_t0",
            anomaly_type="fundamental_change_cluster",
            scope="market",
            description=f"{trade_date} PIT可见财报出现增长、毛利率或现金利润背离异动",
            evidence={"trigger_count": len(triggers), "top": triggers[:20]},
            novelty_score=1.0,
            created_at=datetime.now(UTC).isoformat(),
        )
    ]


def observe_news_attention(db: Database, trade_date: str) -> list[AnomalyCard]:
    """Rule fallback for the T1 news observer: detect week-over-week attention migration."""
    end = date.fromisoformat(trade_date)
    current_start = (end - timedelta(days=6)).isoformat()
    previous_start = (end - timedelta(days=13)).isoformat()
    rows = db.query(
        """SELECT symbol,publish_time,title FROM news_document
        WHERE publish_time>=? AND publish_time<? ORDER BY publish_time""",
        (previous_start, end.isoformat() + "T23:59:59"),
    )
    if not rows:
        return []
    current: dict[str, int] = {}
    previous: dict[str, int] = {}
    titles: dict[str, list[str]] = {}
    for row in rows:
        symbol = str(row["symbol"])
        published = str(row["publish_time"])[:10]
        bucket = current if published >= current_start else previous
        bucket[symbol] = bucket.get(symbol, 0) + 1
        titles.setdefault(symbol, []).append(str(row["title"]))
    surges = [
        {
            "symbol": symbol,
            "current_7d": count,
            "previous_7d": previous.get(symbol, 0),
            "titles": titles[symbol][-3:],
        }
        for symbol, count in current.items()
        if count >= 3 and count >= max(2 * previous.get(symbol, 0), 3)
    ]
    if not surges:
        return []
    surges.sort(key=lambda item: item["current_7d"], reverse=True)
    return [
        AnomalyCard(
            card_id="card_" + uuid.uuid4().hex[:16],
            observer="news_t1_rule_fallback",
            anomaly_type="attention_migration",
            scope="market",
            description=f"{trade_date} 新闻关注度周环比迁移，需检验事件后超额收益",
            evidence={"surge_count": len(surges), "top": surges[:20]},
            novelty_score=1.0,
            created_at=datetime.now(UTC).isoformat(),
        )
    ]
