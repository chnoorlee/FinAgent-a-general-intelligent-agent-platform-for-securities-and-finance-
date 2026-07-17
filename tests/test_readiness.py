from __future__ import annotations

from fastapi import Response, status

from finagent import api
from finagent.capital_gate import CAPITAL_GATE_LABELS
from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.db import Database
from finagent.readiness import runtime_readiness


def test_demo_is_operational_but_never_capital_ready(demo_db) -> None:
    result = runtime_readiness(Settings(), demo_db)

    assert result["operational_ready"] is True
    assert result["ready"] is result["operational_ready"]
    assert result["capital_ready"] is False
    assert result["capital_checks"] == {name: False for name in CAPITAL_GATE_LABELS}
    assert "真实 BrokerAdapter 尚未配置并通过双人审计" in result["capital_blockers"]


def test_live_missing_configuration_is_not_operational_or_capital_ready(
    tmp_path,
) -> None:
    db = Database(f"sqlite:///{tmp_path / 'empty.db'}")
    db.init_schema()
    result = runtime_readiness(Settings(mode="live", db_url=db.url), db)

    assert result["operational_ready"] is False
    assert result["ready"] is False
    assert result["capital_ready"] is False
    assert len(result["capital_blockers"]) == len(CAPITAL_GATE_LABELS) + 1


def test_ready_endpoint_uses_operational_not_capital_gate(demo_db, monkeypatch) -> None:
    settings = Settings()
    monkeypatch.setattr(api, "runtime", lambda: (settings, demo_db, Repository(demo_db)))
    response = Response()

    result = api.ready(response)

    assert response.status_code == status.HTTP_200_OK
    assert result["operational_ready"] is True
    assert result["capital_ready"] is False


def test_ready_endpoint_returns_503_when_operational_gate_fails(tmp_path, monkeypatch) -> None:
    db = Database(f"sqlite:///{tmp_path / 'not-ready.db'}")
    db.init_schema()
    settings = Settings(mode="live", db_url=db.url)
    monkeypatch.setattr(api, "runtime", lambda: (settings, db, Repository(db)))
    response = Response()

    result = api.ready(response)

    assert response.status_code == status.HTTP_503_SERVICE_UNAVAILABLE
    assert result["operational_ready"] is False
