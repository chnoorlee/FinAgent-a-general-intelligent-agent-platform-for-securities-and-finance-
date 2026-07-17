from __future__ import annotations

import json

import pytest

from finagent.capital_gate import generate_ed25519_keypair, record_capital_evidence
from finagent.config import Settings
from finagent.controls import clear_kill_switch_with_evidence, kill_switch_hash
from finagent.harness.budget import KillSwitch


def _settings(db_url: str, tmp_path) -> Settings:
    signing: dict[str, dict[str, str]] = {}
    public: dict[str, dict[str, str]] = {}
    for role in ["investment", "risk"]:
        private, public_key = generate_ed25519_keypair()
        key_id = f"{role}-clear-v1"
        signing[role] = {"key_id": key_id, "private_key": private}
        public[role] = {key_id: public_key}
    return Settings(
        mode="live",
        db_url=db_url,
        kill_switch_path=tmp_path / ".kill",
        capital_signing_keys=json.dumps(signing),
        capital_public_keyring=json.dumps(public),
    )


def _sign(db, settings: Settings, clearance_id: str, role: str) -> None:
    record_capital_evidence(
        db,
        settings,
        gate_name="kill_switch_clearance",
        evidence_date="2026-07-17",
        attested_by=f"{role}_lead",
        attested_role=role,
        payload={
            "clearance_id": clearance_id,
            "role": role,
            "kill_switch_hash": kill_switch_hash(settings),
            "decision": "approve",
            "comment": "root cause remediated and independently checked",
        },
    )


def test_live_kill_switch_requires_two_role_signatures_for_current_event(demo_db, tmp_path) -> None:
    settings = _settings(demo_db.url, tmp_path)
    switch = KillSwitch(settings.kill_switch_path)
    clearance_id = "clear_" + "1" * 32
    switch.engage("feed divergence")
    first_hash = kill_switch_hash(settings)
    _sign(demo_db, settings, clearance_id, "risk")

    with pytest.raises(PermissionError, match="investment and risk"):
        clear_kill_switch_with_evidence(demo_db, settings, clearance_id=clearance_id)

    _sign(demo_db, settings, clearance_id, "investment")
    result = clear_kill_switch_with_evidence(demo_db, settings, clearance_id=clearance_id)
    assert result["engaged"] is False
    assert result["kill_switch_hash"] == first_hash

    switch.engage("feed divergence")
    assert kill_switch_hash(settings) != first_hash
    with pytest.raises(PermissionError, match="investment and risk"):
        clear_kill_switch_with_evidence(demo_db, settings, clearance_id=clearance_id)
