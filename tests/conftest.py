from __future__ import annotations

import pytest

from finagent.data.demo import seed_demo_database
from finagent.db import Database


@pytest.fixture()
def demo_db(tmp_path):
    db = Database(f"sqlite:///{tmp_path / 'test.db'}")
    seed_demo_database(db, stocks=50, days=320)
    return db
