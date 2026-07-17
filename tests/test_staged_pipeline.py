from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.pipelines.staged import STAGE_ORDER, StagedDailyRunner
from scripts.scheduler import build_scheduler


def test_staged_pipeline_persists_and_enforces_order(demo_db, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    runner = StagedDailyRunner(
        Repository(demo_db),
        Settings(db_url=demo_db.url, kill_switch_path=tmp_path / ".kill"),
        tmp_path / "scheduler_state.json",
    )
    state = runner.run_all("2026-07-14")
    assert state["completed_stages"] == list(STAGE_ORDER)
    assert state["report"]["stats"]["report_type"] == "observation"
    assert (tmp_path / "scheduler_state.json").exists()


def test_scheduler_checks_report_timeout_every_five_minutes(tmp_path):
    scheduler = build_scheduler(Settings(kill_switch_path=tmp_path / ".kill"))
    jobs = {job.id: job for job in scheduler.get_jobs()}
    assert "finagent_report_timeout" in jobs
    assert str(jobs["finagent_report_timeout"].trigger) == "interval[0:05:00]"
