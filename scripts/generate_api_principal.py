from __future__ import annotations

import argparse
import json
import os
import secrets
from pathlib import Path

from finagent.auth import VALID_API_ROLES, token_sha256


def _write_new(path: Path, content: str, *, private: bool) -> None:
    if path.exists():
        raise FileExistsError(f"refusing to overwrite existing credential file: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content + "\n", encoding="utf-8")
    if private:
        os.chmod(path, 0o600)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate one API principal token and public SHA-256 keyring fragment"
    )
    parser.add_argument("--name", required=True)
    parser.add_argument("--role", action="append", choices=sorted(VALID_API_ROLES), required=True)
    parser.add_argument("--token-out", type=Path, required=True)
    parser.add_argument("--fragment-out", type=Path, required=True)
    args = parser.parse_args()
    name = args.name.strip()
    if not name or len(name) > 191:
        raise ValueError("principal name must contain 1-191 characters")
    for output_path in (args.token_out, args.fragment_out):
        if output_path.exists():
            raise FileExistsError(f"refusing to overwrite existing credential file: {output_path}")
    token = secrets.token_urlsafe(32)
    digest = token_sha256(token)
    fragment = {digest: {"name": name, "roles": sorted(set(args.role))}}
    _write_new(args.token_out, token, private=True)
    _write_new(
        args.fragment_out,
        json.dumps(fragment, ensure_ascii=False, indent=2),
        private=False,
    )
    print(
        json.dumps(
            {
                "name": name,
                "roles": sorted(set(args.role)),
                "token_path": str(args.token_out.resolve()),
                "keyring_fragment_path": str(args.fragment_out.resolve()),
                "token_sha256": digest,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
