import numpy as np
import pandas as pd
import pytest

from finagent.data.news_cleaning import clean_news_frame
from finagent.data.pit import build_pit_rows
from finagent.data.qfq import materialize_qfq
from finagent.tools.factors import (
    FUNDAMENTAL_FACTORS,
    PRICE_FACTORS,
    compute_fundamental_factors,
    compute_price_factors,
    winsorized_zscores,
)
from finagent.tools.fundamental import get_fundamental_pit
from finagent.tools.news import reciprocal_rank_fusion


def test_qfq_filters_dirty_factors_and_quarantines_missing():
    prices = pd.DataFrame(
        {
            "symbol": ["600519"] * 3 + ["000001"],
            "trade_date": ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-01"],
            "open": [10, 11, 12, 5],
            "high": [11, 12, 13, 6],
            "low": [9, 10, 11, 4],
            "close": [10, 11, 12, 5],
        }
    )
    factors = pd.DataFrame(
        {
            "symbol": ["600519", "600519"],
            "adjust_date": ["1900-01-01", "2026-01-01"],
            "adj_factor": [99, 2],
        }
    )
    result = materialize_qfq(prices, factors)
    assert result.adjusted.close.tolist() == [20, 22, 24]
    assert result.quarantined.symbol.tolist() == ["000001"]


def test_pit_and_factor_calculation():
    pit = build_pit_rows(
        [{"symbol": "600519", "report_date": "2026-03-31", "revenue": 10}], ["revenue"]
    )
    assert pit[0][2] == "2026-06-29"
    dates = pd.bdate_range("2025-01-01", periods=260)
    history = pd.DataFrame(
        {
            "symbol": "600519",
            "trade_date": dates,
            "close": np.linspace(10, 20, 260),
            "volume": np.linspace(1_000_000, 1_200_000, 260),
            "amount": 100_000_000,
        }
    )
    factors = compute_price_factors(history)
    assert np.isfinite(factors.mom_60d.iloc[0])
    assert "mom_20d_z" in winsorized_zscores(factors).columns


def test_factor_set_includes_pit_fundamentals(demo_db):
    market = pd.DataFrame(
        demo_db.query(
            "SELECT * FROM sys_daily_price_qfq WHERE trade_date<=? ORDER BY symbol,trade_date",
            ("2026-07-14",),
        )
    )
    price = compute_price_factors(market)
    fundamental = compute_fundamental_factors(demo_db, ["600519"], "2026-07-14")
    assert set(PRICE_FACTORS).issubset(price.columns)
    assert set(FUNDAMENTAL_FACTORS).issubset(fundamental.columns)
    rows = get_fundamental_pit(demo_db, "600519", "2026-07-14", 8)
    expected_roe = sum(float(item["net_profit"]) for item in rows[:4]) / float(rows[0]["equity"])
    assert fundamental.iloc[0].roe_ttm == pytest.approx(expected_roe, abs=1e-12)


def test_news_cleaning_deduplicates_and_removes_ads():
    frame = pd.DataFrame(
        [
            {
                "news_id": "1",
                "symbol": "600519",
                "title": "<em>订单</em>进展",
                "summary": "x",
                "publish_time": "2026-07-14 10:00:00",
                "source": "正规",
            },
            {
                "news_id": "2",
                "symbol": "600519",
                "title": "订单进展",
                "summary": "x",
                "publish_time": "2026-07-14 11:00:00",
                "source": "正规",
            },
            {
                "news_id": "3",
                "symbol": "600519",
                "title": "限时优惠加盟",
                "summary": "x",
                "publish_time": "2026-07-14 12:00:00",
                "source": "广告",
            },
        ]
    )
    cleaned, stats = clean_news_frame(frame)
    assert cleaned.news_id.tolist() == ["1"]
    assert stats == {"input": 3, "deduplicated": 1, "advertisements": 1, "output": 1}


def test_news_hybrid_rank_fusion_rewards_cross_retriever_hits():
    lexical = [{"news_id": "a", "title": "A"}, {"news_id": "b", "title": "B"}]
    vector = [{"news_id": "b", "title": "B"}, {"news_id": "c", "title": "C"}]
    fused = reciprocal_rank_fusion([lexical, vector], top_k=3)
    assert fused[0]["news_id"] == "b"
    assert all("summary" in item for item in fused)
