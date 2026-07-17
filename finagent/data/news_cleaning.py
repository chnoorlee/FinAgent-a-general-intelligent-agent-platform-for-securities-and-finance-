from __future__ import annotations

import re

import pandas as pd

AD_KEYWORDS = ("加盟", "招商", "限时优惠", "点击购买", "推广")
SOURCE_BLACKLIST = {"广告", "商业推广"}


def clean_news_frame(frame: pd.DataFrame) -> tuple[pd.DataFrame, dict[str, int]]:
    required = {"news_id", "symbol", "title", "summary", "publish_time", "source"}
    if missing := required - set(frame.columns):
        raise ValueError(f"missing news columns: {sorted(missing)}")
    result = frame.copy()
    initial = len(result)
    result["raw_title"] = result["title"].astype(str)
    result["title"] = result.title.astype(str).map(
        lambda text: re.sub(r"<[^>]+>", "", text).strip()
    )
    result["publish_date"] = pd.to_datetime(result.publish_time).dt.date
    result = result.drop_duplicates(["title", "publish_date"], keep="first")
    after_dedup = len(result)
    advertisement = result.source.astype(str).isin(SOURCE_BLACKLIST) | result.title.astype(str).map(
        lambda title: any(keyword in title for keyword in AD_KEYWORDS)
    )
    result = result[~advertisement].drop(columns=["publish_date"])
    return result, {
        "input": initial,
        "deduplicated": initial - after_dedup,
        "advertisements": int(advertisement.sum()),
        "output": len(result),
    }
