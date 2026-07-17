from __future__ import annotations

import json
from datetime import date, timedelta

import numpy as np
import pandas as pd

from finagent.db import Database

INDUSTRIES = [
    "食品饮料",
    "银行",
    "电子",
    "医药生物",
    "机械设备",
    "计算机",
    "电力设备",
    "汽车",
    "化工",
    "公用事业",
]


def _symbols(count: int) -> list[str]:
    base = ["600519"]
    base.extend(f"{600000 + i:06d}" for i in range(count // 2) if f"{600000 + i:06d}" != "600519")
    base.extend(f"{i + 1:06d}" for i in range(count))
    return base[:count]


def seed_demo_database(
    db: Database, *, end_date: date = date(2026, 7, 14), stocks: int = 80, days: int = 360
) -> dict[str, int | str]:
    """Create deterministic synthetic data for integration tests and demos only."""
    if db.dialect != "sqlite":
        raise RuntimeError("synthetic demo data can only be loaded into SQLite")
    db.init_schema()
    for table in [
        "sys_daily_price_qfq",
        "sys_pit_financial",
        "sys_factor_daily",
        "news_document",
        "agent_signal_registry",
        "agent_signal_value",
        "agent_anomaly_card",
        "agent_hypothesis",
        "agent_backtest_run",
        "agent_funnel_snapshot",
        "agent_decision_archive",
        "agent_daily_report",
        "agent_trace_log",
        "paper_order",
        "paper_position",
        "paper_account",
        "trade_approval",
        "capital_gate_evidence",
        "live_order_event",
        "live_order",
    ]:
        db.execute(f"DELETE FROM {table}")

    rng = np.random.default_rng(20260715)
    dates = pd.bdate_range(end=end_date, periods=days)
    symbols = _symbols(stocks)
    price_rows: list[tuple[object, ...]] = []
    pit_rows: list[tuple[object, ...]] = []
    news_rows: list[tuple[object, ...]] = []

    market_cycle = 0.00015 + 0.0008 * np.sin(np.linspace(0, 8 * np.pi, days))
    for index, symbol in enumerate(symbols):
        industry = INDUSTRIES[index % len(INDUSTRIES)]
        name = ("ST" if index in {1, 2} else "示例") + f"股票{index + 1:02d}"
        beta = 0.65 + (index % 9) * 0.1
        alpha = ((index % 13) - 6) * 0.000035
        noise = rng.normal(0, 0.013 + (index % 5) * 0.0015, days)
        returns = beta * market_cycle + alpha + noise
        close = (10 + index * 0.35) * np.exp(np.cumsum(returns))
        open_ = close * (1 + rng.normal(0, 0.003, days))
        high = np.maximum(open_, close) * (1 + rng.uniform(0.001, 0.018, days))
        low = np.minimum(open_, close) * (1 - rng.uniform(0.001, 0.018, days))
        volume = rng.lognormal(mean=15.2 + (index % 3) * 0.25, sigma=0.25, size=days)
        amount = volume * close * (8 + index % 5)
        if index in {3, 4}:
            amount *= 0.12
        if index == 5:
            volume[-1] = 0
            amount[-1] = 0
        for day_index, trade_day in enumerate(dates):
            price_rows.append(
                (
                    symbol,
                    trade_day.date().isoformat(),
                    name,
                    industry,
                    float(open_[day_index]),
                    float(high[day_index]),
                    float(low[day_index]),
                    float(close[day_index]),
                    float(volume[day_index]),
                    float(amount[day_index]),
                    1.0,
                    end_date.isoformat(),
                )
            )

        quarter_ends = pd.date_range(end=end_date, periods=10, freq="QE")
        for q_index, report_day in enumerate(quarter_ends):
            scale = 1 + 0.035 * q_index + alpha * 400
            revenue = (1.0e9 + index * 2.1e7) * scale
            profit_margin = 0.06 + (index % 11) * 0.008
            net_profit = revenue * profit_margin
            ocf = net_profit * (0.75 + (index % 7) * 0.08)
            assets = 6.0e9 + index * 1.2e8
            liabilities = assets * (0.30 + (index % 8) * 0.045)
            payload = {
                "revenue": revenue,
                "net_profit": net_profit,
                "ocf": ocf,
                "total_assets": assets,
                "total_liabilities": liabilities,
                "equity": assets - liabilities,
                "gross_profit": revenue * (profit_margin + 0.14),
            }
            pit_rows.append(
                (
                    symbol,
                    report_day.date().isoformat(),
                    (report_day.date() + timedelta(days=90)).isoformat(),
                    1,
                    "synthetic_estimated_90d",
                    json.dumps(payload, ensure_ascii=False),
                )
            )

        titles = [
            "公司披露新订单进展",
            "行业政策持续推进",
            "机构关注经营改善",
        ]
        if index % 17 == 0:
            titles.append("公司收到立案调查通知，存在重大风险")
        for news_index, title in enumerate(titles):
            publish = end_date - timedelta(days=news_index + index % 3)
            news_rows.append(
                (
                    f"demo_{symbol}_{news_index}",
                    symbol,
                    title,
                    "本条内容为 FinAgent 演示模式合成新闻，不代表真实公司事件。",
                    publish.isoformat() + "T16:00:00",
                    "synthetic_demo",
                    title,
                )
            )

    db.executemany(
        """INSERT INTO sys_daily_price_qfq
        (symbol,trade_date,name,industry,open,high,low,close,volume,amount,adj_factor,src_updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        price_rows,
    )
    db.executemany(
        """INSERT INTO sys_pit_financial
        (symbol,report_date,visible_date,is_estimated,source,payload) VALUES (?,?,?,?,?,?)""",
        pit_rows,
    )
    db.executemany(
        """INSERT INTO news_document
        (news_id,symbol,title,summary,publish_time,source,raw_title) VALUES (?,?,?,?,?,?,?)""",
        news_rows,
    )
    db.execute(
        "INSERT INTO paper_account(account_id,cash,equity,updated_at) VALUES (?,?,?,?)",
        ("demo", 10_000_000, 10_000_000, end_date.isoformat()),
    )
    return {
        "mode": "synthetic_demo",
        "stocks": len(symbols),
        "price_rows": len(price_rows),
        "financial_rows": len(pit_rows),
        "news_rows": len(news_rows),
        "last_trade_date": end_date.isoformat(),
    }
