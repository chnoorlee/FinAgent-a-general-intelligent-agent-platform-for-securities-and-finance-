"""Build the public, synthetic Pages snapshot without reading a configured database."""

from __future__ import annotations

import json
from contextlib import chdir
from dataclasses import asdict
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Any

import pandas as pd
from langsmith import tracing_context

from finagent.config import Settings
from finagent.data.demo import seed_demo_database
from finagent.data.repository import Repository
from finagent.db import Database
from finagent.pipelines.daily import DailyPipeline, DailyState
from finagent.research.backtest import CrossSectionalBacktester, Performance

OUTPUT = Path(__file__).resolve().parents[1] / "site" / "snapshot.json"
HISTORY = 251


def _performance(metrics: Performance) -> dict[str, int | float]:
    return {key: round(value, 10) for key, value in asdict(metrics).items()}


def _indices(market: pd.DataFrame, benchmark: pd.Series) -> list[dict[str, Any]]:
    """Rebalance equal weights daily, rebasing at 1000 before trimming chart history."""
    close = market.pivot(index="trade_date", columns="symbol", values="close").sort_index()
    industry = market.groupby("symbol").industry.first()
    returns = close.pct_change(fill_method=None).fillna(0)
    sectors = (1 + returns.T.groupby(industry).mean().T).cumprod()
    sectors.insert(0, "样本等权", benchmark)
    return [
        {"name": name, "values": (values * 1000).round(4).tolist()}
        for name, values in sectors.tail(HISTORY).items()
    ]


def _stocks(state: DailyState, market: pd.DataFrame) -> list[dict[str, Any]]:
    weights = {p["symbol"]: p["weight"] for p in state["portfolio"]["positions"]}
    metrics = {row["symbol"]: row for row in state["metrics"]}
    by_symbol = market.groupby("symbol")
    decisions = sorted(state["decisions"], key=lambda d: (d["rating"], -d["final_score"]))
    stocks = []
    for decision in decisions:
        symbol = decision["symbol"]
        history = by_symbol.get_group(symbol).tail(HISTORY)
        data = metrics[symbol]
        stocks.append(
            {
                "symbol": symbol,
                "name": data["name"],
                "industry": data["industry"],
                "weight": weights.get(symbol, 0),
                "rating": decision["rating"],
                "final_score": decision["final_score"],
                "decision_id": decision["decision_id"],
                "key_risk": decision["key_risk"],
                "verdict_reason": decision["verdict_reason"],
                "mom_20d": round(data["mom_20d"], 10),
                "mom_60d": round(data["mom_60d"], 10),
                "vol_20d": round(data["vol_20d"], 10),
                "max_drawdown_250d": round(data["max_drawdown_250d"], 10),
                "beta_250d": round(data["beta_250d"], 10),
                "signals": state["signal_payloads"][symbol],
                "close": history.close.round(4).tolist(),
                "volume": history.volume.round().astype(int).tolist(),
            }
        )
    return stocks


def build_snapshot() -> dict[str, Any]:
    # Use explicit defaults, never Settings.from_env(). The pipeline writes its report
    # relative to cwd, so keep that side effect in a disposable directory.
    settings = Settings(mode="demo", db_url="sqlite:///:memory:")
    db = Database(settings.db_url)
    seed = seed_demo_database(db)
    repo = Repository(db)
    with TemporaryDirectory() as temp, chdir(temp), tracing_context(enabled=False):
        trace = f"demo-{seed['last_trade_date']}"
        state = DailyPipeline(repo, settings).run(trace_id=trace)
    market = repo.market_history(state["trade_date"], sessions=5000)
    engine = CrossSectionalBacktester(
        transaction_cost_bps=settings.transaction_cost_bps,
        slippage_bps=settings.slippage_bps,
    )
    result, curves = engine.run_with_curves(market)
    dates = curves.index.strftime("%Y-%m-%d").tolist()
    portfolio = state["portfolio"]
    return {
        "date": state["trade_date"],
        "trace": state["trace_id"],
        "mode": seed["mode"],
        "universe": state["qc"]["symbols"],
        "stages": {
            "candidate": len(state["candidate_pool"]),
            "watch": len(state["watch_pool"]),
            "selected": len(state["selected_pool"]),
            "debate": len(state["decisions"]),
            "portfolio": len(portfolio["positions"]),
        },
        "cash": portfolio["cash_weight"],
        "limits": {"symbol": settings.max_symbol_weight, "industry": settings.max_industry_weight},
        "vetoes": portfolio["vetoes"],
        "macro": state["macro"],
        "indices": _indices(market, curves.benchmark),
        "stocks": _stocks(state, market),
        "dates": dates[-HISTORY:],
        "backtest": {
            "dates": dates,
            "strategy": curves.strategy.round(10).tolist(),
            "benchmark": curves.benchmark.round(10).tolist(),
            "full": _performance(result.full),
            "out_of_sample": _performance(result.out_of_sample),
            "oos_passes_gate": result.oos_passes_gate,
        },
    }


def main() -> None:
    data = json.dumps(build_snapshot(), ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    OUTPUT.parent.mkdir(exist_ok=True)
    OUTPUT.write_text(data + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
