from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.pipelines.daily import DailyPipeline


def test_daily_pipeline_end_to_end(demo_db, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    settings = Settings(db_url=demo_db.url, kill_switch_path=tmp_path / ".kill")
    state = DailyPipeline(Repository(demo_db), settings).run("2026-07-14")
    assert state["qc"]["status"] == "passed"
    assert state["decisions"]
    assert all(3 <= len(item["bull_case"]) <= 5 for item in state["decisions"])
    assert all(3 <= len(item["bear_case"]) <= 5 for item in state["decisions"])
    assert all(
        point["evidence_ref"].startswith("sig_")
        for item in state["decisions"]
        for point in [*item["bull_case"], *item["bear_case"]]
    )
    assert len(state["portfolio"]["positions"]) <= 20
    assert state["report"]["report_id"] == "rpt_20260714"
    content = state["report"]["content_md"]
    assert "| 代码 | 名称 | 申万行业 |" in content
    assert "- 基本面：" in content
    assert "- 近期事件：" in content
    assert "- 多方摘要：" in content
    assert "[agent_decision_archive:rating,final_score,verdict_reason]" in content
    assert (tmp_path / "reports" / "2026-07-14.md").exists()
    traces = demo_db.query("SELECT * FROM agent_trace_log WHERE trace_id=?", (state["trace_id"],))
    assert len(traces) >= 9
    assert any(item["event_type"] == "llm" and item["status"] == "fallback" for item in traces)
    tool_names = {item["agent_name"] for item in traces if item["event_type"] == "tool"}
    assert {
        "get_market_history",
        "get_price_adj",
        "get_fundamental_pit",
        "search_news",
    } <= tool_names
    assert {"store_signals", "store_decisions", "store_report"} <= tool_names
