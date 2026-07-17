from __future__ import annotations

import json

from fastapi.testclient import TestClient

from finagent import api
from finagent.auth import authenticate_api_token, token_sha256
from finagent.config import Settings
from finagent.data.repository import Repository


def _settings(tmp_path) -> Settings:
    keyring = {
        token_sha256("approver-token"): {
            "name": "risk_approver",
            "roles": ["trade_approver"],
        },
        token_sha256("trader-token"): {
            "name": "trader_one",
            "roles": ["trader"],
        },
        token_sha256("risk-token"): {
            "name": "risk_operator",
            "roles": ["risk_operator"],
        },
        token_sha256("admin-token"): {"name": "admin_one", "roles": ["admin"]},
    }
    return Settings(
        mode="live",
        db_url="sqlite:///:memory:",
        kill_switch_path=tmp_path / ".kill",
        api_principal_keyring=json.dumps(keyring),
    )


def test_api_tokens_resolve_to_named_roles_without_storing_plaintext(tmp_path) -> None:
    settings = _settings(tmp_path)

    principal = authenticate_api_token(settings, "trader-token")

    assert principal.name == "trader_one"
    assert principal.roles == frozenset({"trader"})
    assert "trader-token" not in settings.api_principal_keyring.get_secret_value()


def test_live_api_rejects_missing_wrong_role_and_operator_spoofing(
    demo_db, tmp_path, monkeypatch
) -> None:
    settings = _settings(tmp_path).model_copy(update={"db_url": demo_db.url})
    monkeypatch.setattr(api, "runtime", lambda: (settings, demo_db, Repository(demo_db)))
    client = TestClient(api.app)
    payload = {"source_decision_id": "dec-live", "operator": "risk_approver"}

    assert client.post("/live/approve", json=payload).status_code == 401
    assert (
        client.post(
            "/live/approve",
            json=payload,
            headers={"X-API-Key": "trader-token"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            "/live/approve",
            json={**payload, "operator": "someone_else"},
            headers={"X-API-Key": "approver-token"},
        ).status_code
        == 403
    )
    accepted = client.post(
        "/live/approve",
        json=payload,
        headers={"X-API-Key": "approver-token"},
    )
    assert accepted.status_code == 200
    assert accepted.json()["approved_by"] == "risk_approver"


def test_live_kill_switch_engage_is_role_bound_and_api_clear_is_refused(
    demo_db, tmp_path, monkeypatch
) -> None:
    settings = _settings(tmp_path).model_copy(update={"db_url": demo_db.url})
    monkeypatch.setattr(api, "runtime", lambda: (settings, demo_db, Repository(demo_db)))
    client = TestClient(api.app)

    denied = client.post(
        "/kill-switch/engage",
        json={"reason": "market data anomaly"},
        headers={"X-API-Key": "trader-token"},
    )
    assert denied.status_code == 403
    engaged = client.post(
        "/kill-switch/engage",
        json={"reason": "market data anomaly"},
        headers={"X-API-Key": "risk-token"},
    )
    assert engaged.status_code == 200
    assert settings.kill_switch_path.exists()

    refused = client.post(
        "/kill-switch/clear",
        headers={"X-API-Key": "admin-token"},
    )
    assert refused.status_code == 409
    assert settings.kill_switch_path.exists()
