from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.pipelines.research import ResearchPipeline


def test_research_pipeline_archives_failed_hypothesis(demo_db, tmp_path):
    settings = Settings(db_url=demo_db.url, kill_switch_path=tmp_path / ".kill")
    result = ResearchPipeline(Repository(demo_db), settings).run("2026-07-14")
    assert result["cards"] >= 1
    assert result["hypotheses"] >= 1
    assert result["runs"]
    assert demo_db.scalar("SELECT COUNT(*) FROM agent_backtest_run") == 1
    assert (
        demo_db.scalar(
            "SELECT COUNT(*) FROM agent_hypothesis WHERE status IN ('passed','rejected')"
        )
        == 1
    )
    tool_names = {
        row["agent_name"]
        for row in demo_db.query(
            "SELECT agent_name FROM agent_trace_log WHERE trace_id=? AND event_type='tool'",
            (result["trace_id"],),
        )
    }
    assert {"get_market_history", "observe_fundamental_pit", "observe_news_attention"} <= tool_names
    assert {"run_backtest", "store_backtest_run", "update_hypothesis_status"} <= tool_names
