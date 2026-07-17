import pytest

from finagent.agents.trader_coordinator import (
    TradeIntent,
    approve_trade,
    coordinate_mock_trade,
    get_account_snapshot,
    place_order_mock,
)


def test_paper_order_requires_approval_and_is_idempotent(demo_db):
    intent = TradeIntent(
        symbol="600519",
        direction="buy",
        weight=0.05,
        reason="test",
        source_decision_id="dec_test_001",
    )
    with pytest.raises(PermissionError):
        place_order_mock(demo_db, trace_id="trace", intent=intent, price=10.0)
    approve_trade(demo_db, intent.source_decision_id, "risk_operator")
    first = place_order_mock(demo_db, trace_id="trace", intent=intent, price=10.0)
    second = place_order_mock(demo_db, trace_id="trace", intent=intent, price=10.0)
    assert first["order_id"] == second["order_id"]
    assert demo_db.scalar("SELECT COUNT(*) FROM paper_order") == 1
    assert demo_db.scalar("SELECT COUNT(*) FROM paper_position") == 1
    assert get_account_snapshot(demo_db)["positions"][0]["symbol"] == "600519"


def test_coordinator_veto_is_explicit_and_replayable(demo_db):
    result = coordinate_mock_trade(
        demo_db,
        trace_id="trace_veto",
        decision={
            "decision_id": "dec_veto_001",
            "symbol": "600519",
            "rating": "A",
            "verdict_reason": "test",
        },
        risk_context={
            "weight": 0.05,
            "major_negative": True,
            "halted": False,
            "is_st": False,
            "amount_20d": 100_000_000,
        },
        operator="risk_operator",
        price=10.0,
    )
    assert result["status"] == "veto"
    assert demo_db.scalar("SELECT COUNT(*) FROM paper_order") == 0
    trace = demo_db.one(
        "SELECT event_type,status FROM agent_trace_log WHERE trace_id=?", ("trace_veto",)
    )
    assert trace == {"event_type": "pre_trade", "status": "veto"}


def test_coordinator_mock_fill_is_replayable(demo_db):
    result = coordinate_mock_trade(
        demo_db,
        trace_id="trace_fill",
        decision={
            "decision_id": "dec_fill_001",
            "symbol": "600519",
            "rating": "A",
            "verdict_reason": "test",
        },
        risk_context={
            "weight": 0.05,
            "major_negative": False,
            "halted": False,
            "is_st": False,
            "amount_20d": 100_000_000,
        },
        operator="risk_operator",
        price=10.0,
    )
    assert result["status"] == "filled_mock"
    trace = demo_db.one(
        "SELECT event_type,status FROM agent_trace_log WHERE trace_id=?", ("trace_fill",)
    )
    assert trace == {"event_type": "trade", "status": "filled_mock"}
