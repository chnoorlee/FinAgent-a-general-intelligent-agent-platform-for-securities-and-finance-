from __future__ import annotations

import hashlib

from finagent.capital_gate import verify_capital_ledger
from finagent.config import Settings
from finagent.db import Database
from finagent.harness.budget import KillSwitch


def kill_switch_hash(settings: Settings) -> str:
    switch = KillSwitch(settings.kill_switch_path)
    if not switch.engaged:
        raise RuntimeError("kill switch is not engaged")
    return hashlib.sha256(settings.kill_switch_path.read_bytes()).hexdigest()


def clear_kill_switch_with_evidence(
    db: Database,
    settings: Settings,
    *,
    clearance_id: str,
) -> dict[str, object]:
    """Clear only after investment and risk sign the current unique switch event."""
    if settings.mode != "live":
        raise PermissionError("signed kill-switch clearance is only used in live mode")
    current_hash = kill_switch_hash(settings)
    integrity, rows, errors = verify_capital_ledger(db, settings)
    if not integrity:
        raise PermissionError(
            "capital evidence ledger integrity check failed: " + "; ".join(errors)
        )
    roles = {
        str(row["attested_role"])
        for row in rows
        if row["gate_name"] == "kill_switch_clearance"
        and row["payload"]["clearance_id"] == clearance_id
        and row["payload"]["kill_switch_hash"] == current_hash
        and row["payload"]["decision"] == "approve"
    }
    if not {"investment", "risk"}.issubset(roles):
        raise PermissionError(
            "current kill-switch event requires independent investment and risk signatures"
        )
    KillSwitch(settings.kill_switch_path).clear()
    return {
        "engaged": False,
        "clearance_id": clearance_id,
        "kill_switch_hash": current_hash,
        "signed_roles": sorted(roles),
    }
