from finagent.tools.fundamental import get_fundamental_pit


def test_pit_never_exposes_future_report(demo_db):
    before = get_fundamental_pit(demo_db, "600519", "2026-05-01", 20)
    after = get_fundamental_pit(demo_db, "600519", "2026-07-14", 20)
    assert all(row["visible_date"] <= "2026-05-01" for row in before)
    assert all(row["visible_date"] <= "2026-07-14" for row in after)
    assert len(after) >= len(before)
