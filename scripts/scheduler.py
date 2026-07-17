from __future__ import annotations

import argparse
import time
from collections.abc import Callable
from datetime import date
from pathlib import Path

from apscheduler.schedulers.blocking import BlockingScheduler

from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.db import Database
from finagent.pipelines.staged import StagedDailyRunner

STATE_PATH = Path("data/scheduler_state.json")


def runtime() -> tuple[Settings, Database, StagedDailyRunner]:
    settings = Settings.from_env()
    db = Database(settings.db_url)
    if db.dialect == "sqlite":
        db.init_schema()
    return settings, db, StagedDailyRunner(Repository(db), settings, STATE_PATH)


def retry_once(name: str, action: Callable[[], object]) -> None:
    last_error: Exception | None = None
    for attempt in range(2):
        try:
            action()
            print({"stage": name, "status": "ok", "attempt": attempt + 1})
            return
        except Exception as exc:
            last_error = exc
            print({"stage": name, "status": "retry", "attempt": attempt + 1, "error": str(exc)})
            if attempt == 0:
                time.sleep(5)
    raise RuntimeError(f"scheduled stage failed after retry: {name}") from last_error


def start_qc() -> None:
    _, db, runner = runtime()
    trade_date = date.today().isoformat()
    rows = int(
        db.scalar("SELECT COUNT(*) FROM sys_daily_price_qfq WHERE trade_date=?", (trade_date,)) or 0
    )
    if rows == 0:
        print({"stage": "qc", "status": "skipped", "reason": "no current trading session data"})
        return
    retry_once("qc", lambda: runner.qc(trade_date))


def run_stage(name: str) -> None:
    _, _, runner = runtime()
    retry_once(name, getattr(runner, name))


def expire_pending_reports() -> None:
    _, _, runner = runtime()
    downgraded = runner.expire_pending_reports(30)
    print(
        {
            "stage": "report_timeout",
            "status": "ok",
            "downgraded": [report["report_id"] for report in downgraded],
        }
    )


def build_scheduler(settings: Settings) -> BlockingScheduler:
    scheduler = BlockingScheduler(timezone=settings.timezone)
    common = {"day_of_week": "mon-fri", "max_instances": 1, "coalesce": True}
    for name, hour, minute, action in [
        ("qc", 15, 30, start_qc),
        ("funnel", 16, 0, lambda: run_stage("funnel")),
        ("sentiment", 16, 30, lambda: run_stage("sentiment")),
        ("analysis", 17, 0, lambda: run_stage("analysis")),
        ("risk", 18, 0, lambda: run_stage("risk")),
        ("report", 18, 30, lambda: run_stage("report")),
    ]:
        scheduler.add_job(
            action,
            "cron",
            id=f"finagent_{name}",
            hour=hour,
            minute=minute,
            misfire_grace_time=900,
            replace_existing=True,
            **common,
        )
    scheduler.add_job(
        expire_pending_reports,
        "interval",
        id="finagent_report_timeout",
        minutes=5,
        max_instances=1,
        coalesce=True,
        replace_existing=True,
    )
    return scheduler


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--run-once", action="store_true")
    parser.add_argument("--date")
    args = parser.parse_args()
    settings, _, runner = runtime()
    if args.run_once:
        state = runner.run_all(args.date)
        print(
            {
                "trace_id": state["trace_id"],
                "trade_date": state["trade_date"],
                "completed_stages": state["completed_stages"],
                "report_id": state["report"]["report_id"],
            }
        )
        return
    scheduler = build_scheduler(settings)
    for job in scheduler.get_jobs():
        print({"job": job.id, "next_run": str(job.next_run_time)})
    scheduler.start()


if __name__ == "__main__":
    main()
