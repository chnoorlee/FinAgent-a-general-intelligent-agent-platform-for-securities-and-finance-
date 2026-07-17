from finagent.config import Settings
from finagent.pipelines.hello import run


def test_hello_is_two_stage_auditable_pipeline(demo_db, tmp_path):
    result = run("600519", Settings(db_url=demo_db.url, kill_switch_path=tmp_path / ".kill"))
    assert len(result["closes"]) == 20
    assert result["summary"]
    events = result["trace_events"]
    assert [event["agent_name"] for event in events] == ["hello_sql", "hello_t1"]
