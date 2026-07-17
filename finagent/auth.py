from __future__ import annotations

import hashlib
import hmac
import json
from typing import Any

from pydantic import BaseModel, Field

from finagent.config import Settings

VALID_API_ROLES = {
    "viewer",
    "pipeline_operator",
    "report_reviewer",
    "trade_approver",
    "trader",
    "risk_operator",
    "admin",
}


class Principal(BaseModel):
    name: str = Field(min_length=1, max_length=191)
    roles: frozenset[str]

    def has_any_role(self, allowed: set[str]) -> bool:
        return "admin" in self.roles or bool(self.roles & allowed)


def token_sha256(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _keyring(settings: Settings) -> dict[str, Any]:
    if settings.api_principal_keyring is None:
        return {}
    try:
        value = json.loads(settings.api_principal_keyring.get_secret_value())
    except json.JSONDecodeError as exc:
        raise PermissionError("API principal keyring is invalid JSON") from exc
    if not isinstance(value, dict):
        raise PermissionError("API principal keyring must be a JSON object")
    return value


def authenticate_api_token(settings: Settings, token: str | None) -> Principal:
    keyring = _keyring(settings)
    if keyring:
        if not token:
            raise PermissionError("API token is required")
        supplied_hash = token_sha256(token)
        entry: Any = None
        for configured_hash, candidate in keyring.items():
            if hmac.compare_digest(str(configured_hash), supplied_hash):
                entry = candidate
        if not isinstance(entry, dict):
            raise PermissionError("invalid API token")
        name = str(entry.get("name") or "").strip()
        roles_raw = entry.get("roles")
        if not name or not isinstance(roles_raw, list):
            raise PermissionError("API principal entry is invalid")
        roles = frozenset(str(role) for role in roles_raw)
        if not roles or not roles.issubset(VALID_API_ROLES):
            raise PermissionError("API principal has invalid roles")
        return Principal(name=name, roles=roles)
    if settings.mode == "demo" and settings.api_key:
        if not token or not hmac.compare_digest(token, settings.api_key):
            raise PermissionError("invalid API token")
        return Principal(name="demo-api", roles=frozenset(VALID_API_ROLES))
    if settings.mode == "demo" and not settings.api_key:
        return Principal(name="demo-local", roles=frozenset(VALID_API_ROLES))
    raise PermissionError("live API principal keyring is not configured")
