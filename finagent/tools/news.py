from __future__ import annotations

import re
import time
from datetime import date
from typing import Any

from finagent.db import Database


def clean_title(value: str) -> str:
    return re.sub(r"<[^>]+>", "", value).strip()


def search_news(
    db: Database,
    symbol: str,
    t_start: date | str,
    t_end: date | str,
    query: str = "",
    top_k: int = 10,
) -> list[dict[str, Any]]:
    started = time.perf_counter()
    start = t_start.isoformat() if isinstance(t_start, date) else t_start
    end = t_end.isoformat() if isinstance(t_end, date) else t_end
    rows = db.query(
        """SELECT news_id,title,summary,publish_time,source FROM news_document
        WHERE symbol=? AND publish_time>=? AND publish_time<? ORDER BY publish_time DESC LIMIT 100""",
        (
            symbol,
            start,
            end + "T23:59:59",
        ),
    )
    terms = {part.lower() for part in re.findall(r"[\w\u4e00-\u9fff]+", query) if part}
    for row in rows:
        text = (row["title"] + " " + row["summary"]).lower()
        row["score"] = sum(term in text for term in terms) / max(len(terms), 1)
        row["title"] = clean_title(row["title"])
    rows.sort(key=lambda item: (item["score"], item["publish_time"]), reverse=True)
    result = rows[:top_k]
    latency = int((time.perf_counter() - started) * 1000)
    for row in result:
        row["latency_ms"] = latency
    return result


def reciprocal_rank_fusion(
    rankings: list[list[dict[str, Any]]], *, top_k: int = 10, rank_constant: int = 60
) -> list[dict[str, Any]]:
    """Fuse lexical and vector rankings without comparing incompatible raw scores."""
    documents: dict[str, dict[str, Any]] = {}
    scores: dict[str, float] = {}
    for ranking in rankings:
        for rank, item in enumerate(ranking, 1):
            news_id = str(item.get("news_id") or "")
            if not news_id:
                continue
            documents[news_id] = {**documents.get(news_id, {}), **item}
            scores[news_id] = scores.get(news_id, 0.0) + 1 / (rank_constant + rank)
    ordered = sorted(scores, key=lambda news_id: scores[news_id], reverse=True)[:top_k]
    return [
        {
            **documents[news_id],
            "summary": documents[news_id].get("summary", ""),
            "rrf_score": scores[news_id],
        }
        for news_id in ordered
    ]
