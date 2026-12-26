import json
from itertools import accumulate
from pathlib import Path

import pytest

from finagent.protocol.signal import SignalObject
from scripts.export_pages import OUTPUT, build_snapshot


def test_public_snapshot_is_reproducible_and_isolated(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("FINAGENT_MODE", "live")
    monkeypatch.setenv("FINAGENT_DB_URL", "sqlite:///private.db")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "do-not-publish")
    data = build_snapshot()
    assert Path.cwd() == tmp_path
    assert not list(tmp_path.iterdir())
    assert data["mode"] == "synthetic_demo"
    assert "do-not-publish" not in json.dumps(data, allow_nan=False)
    assert data == json.loads(OUTPUT.read_text(encoding="utf-8"))


def test_published_stock_histories_signals_and_weights():
    data = json.loads(OUTPUT.read_text(encoding="utf-8"))
    stocks = data["stocks"]
    assert data["universe"] == 80
    assert len(stocks) == data["stages"]["debate"] == 30
    assert len({s["decision_id"] for s in stocks}) == len(stocks)
    assert sum(s["weight"] > 0 for s in stocks) == data["stages"]["portfolio"] == 20
    assert sum(s["weight"] for s in stocks) + data["cash"] == pytest.approx(1)
    assert stocks == sorted(stocks, key=lambda s: (s["rating"], -s["final_score"]))
    for stock in stocks:
        assert 0 <= stock["weight"] <= data["limits"]["symbol"]
        assert len(stock["close"]) == len(stock["volume"]) == len(data["dates"]) == 251
        assert stock["close"][-1] / stock["close"][-21] - 1 == pytest.approx(
            stock["mom_20d"], abs=2e-5
        )
        prices = stock["close"]
        drawdown = max(
            1 - p / high for p, high in zip(prices, accumulate(prices, max), strict=True)
        )
        assert drawdown == pytest.approx(stock["max_drawdown_250d"], abs=2e-5)
        assert len(stock["signals"]) == 3
        for payload in stock["signals"]:
            signal = SignalObject.model_validate(payload)
            assert signal.symbol == stock["symbol"]
            assert signal.trade_date.isoformat() == data["date"]


def test_published_curves_reconcile_to_engine_and_sector_indices():
    data = json.loads(OUTPUT.read_text(encoding="utf-8"))
    backtest = data["backtest"]
    assert backtest["dates"][-251:] == data["dates"]
    assert data["dates"][-1] == data["date"]
    assert len(backtest["dates"]) == backtest["full"]["days"]
    for curve in (backtest["strategy"], backtest["benchmark"]):
        assert len(curve) == len(backtest["dates"])
        assert curve[0] == 1
    assert backtest["strategy"][-1] - 1 == pytest.approx(backtest["full"]["total_return"])
    oos = backtest["out_of_sample"]
    assert oos["days"] == 108  # 360 - 360 * 70%
    start = backtest["strategy"][-oos["days"] - 1]
    assert backtest["strategy"][-1] / start - 1 == pytest.approx(oos["total_return"])
    assert oos["days"] < 120 and not backtest["oos_passes_gate"]
    indices = data["indices"]
    assert len(indices) == 11
    assert all(len(item["values"]) == 251 for item in indices)
    assert indices[0]["name"] == "样本等权"
    assert indices[0]["values"] == pytest.approx(
        [x * 1000 for x in backtest["benchmark"][-251:]], abs=0.000051
    )
