import json
from datetime import UTC, datetime, timedelta

import pytest

from finagent.data.repository import Repository


def test_overdue_report_auto_downgrades_to_non_tradable_observation(demo_db):
    repository = Repository(demo_db)
    created_at = datetime(2026, 7, 14, 10, 0, tzinfo=UTC)
    repository.store_report(
        {
            "report_id": "rpt_timeout",
            "trace_id": "trace_timeout",
            "trade_date": "2026-07-14",
            "content_md": "# Daily report",
            "stats": {"report_type": "rebalance"},
            "status": "pending_review",
            "created_at": created_at.isoformat(),
        }
    )

    assert repository.auto_downgrade_pending_reports(30, created_at + timedelta(minutes=29)) == []
    downgraded = repository.auto_downgrade_pending_reports(30, created_at + timedelta(minutes=31))
    assert [item["report_id"] for item in downgraded] == ["rpt_timeout"]
    report = repository.latest_report()
    assert report["status"] == "auto_observation"
    assert report["confirmed_by"] == "system_timeout"
    assert "未经人工确认" in report["content_md"]
    stats = json.loads(report["stats"])
    assert stats["human_confirmed"] is False
    assert stats["auto_downgrade_reason"] == "pending_review>30m"

    assert repository.auto_downgrade_pending_reports(30, created_at + timedelta(minutes=60)) == []
    with pytest.raises(RuntimeError, match="cannot transition"):
        repository.review_report("rpt_timeout", "late-reviewer", "publish")


def test_report_timeout_must_be_positive(demo_db):
    with pytest.raises(ValueError, match="positive"):
        Repository(demo_db).auto_downgrade_pending_reports(0)
