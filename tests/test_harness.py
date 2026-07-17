import time

import pytest

from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.harness.budget import BudgetExceeded, BudgetManager, KillSwitch, KillSwitchEngaged
from finagent.harness.llm import LLMClient
from finagent.harness.registry import ToolRegistry
from finagent.harness.runtime_tools import build_research_tool_registry, build_runtime_tool_registry
from finagent.harness.trace import TraceLogger
from finagent.sandbox.runner import validate_code


def test_kill_switch(tmp_path):
    switch = KillSwitch(tmp_path / "kill")
    switch.check()
    switch.engage("test")
    with pytest.raises(KillSwitchEngaged):
        switch.check()
    switch.clear()
    switch.check()


def test_budget_limit(tmp_path):
    config = tmp_path / "budget.yaml"
    config.write_text(
        "defaults:\n  daily_calls: 1\n  daily_tokens: 10\nagents: {}\n", encoding="utf-8"
    )
    manager = BudgetManager(config)
    manager.consume("x", 3)
    with pytest.raises(BudgetExceeded):
        manager.consume("x", 3)


def test_live_budget_is_reserved_before_external_llm_call(demo_db, tmp_path, monkeypatch):
    config = tmp_path / "budget-zero.yaml"
    config.write_text(
        "defaults:\n  daily_calls: 0\n  daily_tokens: 10\nagents: {}\n", encoding="utf-8"
    )
    monkeypatch.setattr(
        "finagent.harness.llm.httpx.post",
        lambda *args, **kwargs: pytest.fail("over-budget request reached external LLM"),
    )
    client = LLMClient(
        Settings(
            mode="live",
            db_url=demo_db.url,
            deepseek_api_key="test-only",
            kill_switch_path=tmp_path / ".kill",
        ),
        TraceLogger(demo_db),
        BudgetManager(config),
        KillSwitch(tmp_path / ".kill"),
    )
    assert (
        client.complete_text(
            trace_id="budget-live",
            agent_name="sentiment_t1",
            prompt="input",
            fallback=lambda: "safe-rule-result",
        )
        == "safe-rule-result"
    )
    events = demo_db.query(
        "SELECT event_type,status FROM agent_trace_log WHERE trace_id=? ORDER BY id",
        ("budget-live",),
    )
    assert events == [
        {"event_type": "budget", "status": "exceeded"},
        {"event_type": "llm", "status": "budget_fallback"},
    ]


def test_runtime_tool_registry_declares_agent_data_permissions(demo_db, tmp_path):
    runtime_tools = build_runtime_tool_registry(Repository(demo_db))
    specs = {spec.name: spec for spec in runtime_tools.list_specs()}
    assert {"get_price_adj", "get_fundamental_pit", "search_news"} <= set(specs)
    assert specs["get_price_adj"].permission == "read"
    assert specs["store_signals"].permission == "write"

    result = runtime_tools.execute(
        "get_price_adj",
        "600001",
        "2026-07-14",
        20,
        trace_id="registry-read",
        tracer=TraceLogger(demo_db),
        kill_switch=KillSwitch(tmp_path / ".kill"),
    )
    assert len(result) == 20
    assert (
        demo_db.one(
            "SELECT status FROM agent_trace_log WHERE trace_id=? AND agent_name=?",
            ("registry-read", "get_price_adj"),
        )["status"]
        == "ok"
    )


def test_tool_registry_rejects_and_audits_ungranted_write(demo_db, tmp_path):
    runtime_tools = ToolRegistry()
    runtime_tools.register("unsafe_write", permission="write")(lambda: None)
    with pytest.raises(PermissionError, match="write permission"):
        runtime_tools.execute(
            "unsafe_write",
            trace_id="registry-deny",
            tracer=TraceLogger(demo_db),
            kill_switch=KillSwitch(tmp_path / ".kill"),
        )
    event = demo_db.one(
        "SELECT status,output_summary FROM agent_trace_log WHERE trace_id=?",
        ("registry-deny",),
    )
    assert event["status"] == "rejected"
    assert "write_permission_not_granted" in event["output_summary"]


def test_research_backtest_requires_explicit_sandbox_permission(demo_db, tmp_path):
    research_tools = build_research_tool_registry(Repository(demo_db))
    with pytest.raises(PermissionError, match="sandbox permission"):
        research_tools.execute(
            "run_backtest",
            None,
            10.0,
            5.0,
            trace_id="sandbox-deny",
            tracer=TraceLogger(demo_db),
            kill_switch=KillSwitch(tmp_path / ".kill"),
        )
    event = demo_db.one(
        "SELECT status,output_summary FROM agent_trace_log WHERE trace_id=?",
        ("sandbox-deny",),
    )
    assert event["status"] == "rejected"
    assert "sandbox_permission_not_granted" in event["output_summary"]


def test_tool_timeout_and_rate_limit_are_audited(demo_db, tmp_path):
    switch = KillSwitch(tmp_path / ".kill")
    tracer = TraceLogger(demo_db)

    timeout_tools = ToolRegistry()
    timeout_tools.register("slow_read", timeout=0.01)(lambda: time.sleep(0.05))
    with pytest.raises(TimeoutError, match="timed out"):
        timeout_tools.execute(
            "slow_read", trace_id="tool-timeout", tracer=tracer, kill_switch=switch
        )
    assert (
        demo_db.one("SELECT status FROM agent_trace_log WHERE trace_id=?", ("tool-timeout",))[
            "status"
        ]
        == "timeout"
    )

    limited_tools = ToolRegistry()
    limited_tools.register("limited_read", rate_limit=1)(lambda: "ok")
    assert (
        limited_tools.execute(
            "limited_read", trace_id="tool-rate", tracer=tracer, kill_switch=switch
        )
        == "ok"
    )
    with pytest.raises(RuntimeError, match="rate limit"):
        limited_tools.execute(
            "limited_read", trace_id="tool-rate", tracer=tracer, kill_switch=switch
        )
    statuses = [
        row["status"]
        for row in demo_db.query(
            "SELECT status FROM agent_trace_log WHERE trace_id=? ORDER BY id", ("tool-rate",)
        )
    ]
    assert statuses == ["ok", "rejected"]


@pytest.mark.parametrize(
    "source",
    ["open('/etc/passwd')", "import os", "value = (1).__class__"],
)
def test_sandbox_rejects_escape_primitives(source):
    with pytest.raises(PermissionError):
        validate_code(source)
