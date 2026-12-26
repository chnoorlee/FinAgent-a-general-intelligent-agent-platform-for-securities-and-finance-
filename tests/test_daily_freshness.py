import json

import pytest

from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.pipelines.daily import DailyPipeline

AS_OF = "2026-07-14"


@pytest.fixture
def pipeline(demo_db, tmp_path):
    settings = Settings(db_url=demo_db.url, kill_switch_path=tmp_path / ".kill")
    return DailyPipeline(Repository(demo_db), settings)


def test_bad_series_do_not_influence_ranks_or_benchmark(pipeline, demo_db):
    demo_db.execute(
        "DELETE FROM sys_daily_price_qfq WHERE symbol='600010' AND trade_date=?", (AS_OF,)
    )
    for symbol, column, value in [
        ("600011", "close", 0),
        ("600012", "high", float("inf")),
        ("600013", "low", -1),
        ("600014", "amount", None),
        ("600015", "volume", float("inf")),
        ("600016", "adj_factor", 0),
    ]:
        demo_db.execute(
            f"UPDATE sys_daily_price_qfq SET {column}=? WHERE symbol=? AND trade_date=?",
            (value, symbol, "2026-07-13"),
        )
    state = {"trade_date": AS_OF, "trace_id": "partial"}
    result = pipeline.qc(state)
    assert result["qc"]["symbols"] == 43
    assert result["qc"]["excluded_stale"] == 1
    assert result["qc"]["excluded_invalid"] == 6
    candidates = pipeline.funnel_l1({**state, **result})["candidate_pool"]
    assert candidates
    assert all(item["trade_date"] == AS_OF and not item["halted"] for item in candidates)

    demo_db.execute("DELETE FROM sys_daily_price_qfq WHERE symbol BETWEEN '600010' AND '600016'")
    clean = pipeline.qc({"trade_date": AS_OF, "trace_id": "clean"})
    assert result["metrics"] == clean["metrics"]


def test_inconsistent_bars_and_session_gaps_are_excluded(pipeline, demo_db):
    # All values are finite; the bar is still impossible.
    for symbol, assignment in [
        ("600010", "open=high+1"),
        ("600011", "close=low/2"),
        ("600012", "low=high+1"),
        ("600013", "volume=0"),
        ("600014", "amount=0"),
        ("600015", "volume=0, amount=0"),
    ]:
        demo_db.execute(
            f"UPDATE sys_daily_price_qfq SET {assignment} WHERE symbol=? AND trade_date=?",
            (symbol, "2026-07-13"),
        )
    demo_db.execute(
        "DELETE FROM sys_daily_price_qfq WHERE symbol='600016' AND trade_date='2026-07-13'"
    )
    demo_db.execute(
        "DELETE FROM sys_daily_price_qfq WHERE symbol='600017' AND trade_date < '2025-06-03'"
    )
    result = pipeline.qc({"trade_date": AS_OF, "trace_id": "calendar"})
    assert result["qc"]["excluded_invalid"] == 6
    metrics = {r["symbol"]: r for r in result["metrics"]}
    assert len(metrics) == 44
    assert {"600010", "600011", "600012", "600013", "600014", "600016"}.isdisjoint(metrics)
    assert "600015" in metrics  # A zero-turnover suspension is a valid observation.
    assert 250 < metrics["600017"]["listed_sessions"] < 320


@pytest.mark.parametrize(("day", "stale"), [("2026-07-15", 50), ("2000-01-01", 0)])
def test_missing_market_session_is_blocked_and_traced(pipeline, demo_db, day, stale):
    with pytest.raises(RuntimeError, match="data quality blocked"):
        pipeline.qc({"trade_date": day, "trace_id": "blocked"})
    summary = demo_db.scalar(
        "SELECT output_summary FROM agent_trace_log WHERE trace_id='blocked' AND agent_name='qc_t0'"
    )
    qc = json.loads(summary)
    assert qc["status"] == "blocked"
    assert qc["symbols"] == 0
    assert qc["excluded_stale"] == stale


@pytest.mark.parametrize("removed_date", [AS_OF, "2026-07-13"])
def test_technical_signal_rechecks_price_after_stage_restart(pipeline, demo_db, removed_date):
    state = {"trade_date": AS_OF, "trace_id": "resume"}
    state.update(pipeline.qc(state))
    item = pipeline.funnel_l1(state)["candidate_pool"][0]
    demo_db.execute(
        "DELETE FROM sys_daily_price_qfq WHERE symbol=? AND trade_date=?",
        (item["symbol"], removed_date),
    )
    with pytest.raises(RuntimeError, match="technical signal"):
        pipeline.sentiment({**state, "watch_pool": [item]})
    assert demo_db.scalar("SELECT COUNT(*) FROM agent_signal_value") == 0
