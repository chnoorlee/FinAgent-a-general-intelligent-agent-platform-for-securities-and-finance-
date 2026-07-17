from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path

from finagent.capital_gate import SIGNOFF_ROLES, generate_ed25519_keypair

ROLES = SIGNOFF_ROLES | {"automation", "broker_audit"}


def _write_new(path: Path, content: str, *, private: bool) -> None:
    if path.exists():
        raise FileExistsError(f"refusing to overwrite existing key file: {path}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content + "\n", encoding="utf-8")
    if private:
        os.chmod(path, 0o600)


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate one offline Ed25519 capital role key")
    parser.add_argument("--role", choices=sorted(ROLES), required=True)
    parser.add_argument("--key-id", required=True)
    parser.add_argument("--private-out", type=Path, required=True)
    parser.add_argument("--public-out", type=Path, required=True)
    args = parser.parse_args()
    if not args.key_id.strip() or len(args.key_id) > 64:
        raise ValueError("key-id must contain 1-64 characters")
    for output_path in (args.private_out, args.public_out):
        if output_path.exists():
            raise FileExistsError(f"refusing to overwrite existing key file: {output_path}")
    private_key, public_key = generate_ed25519_keypair()
    private_fragment = {args.role: {"key_id": args.key_id, "private_key": private_key}}
    public_fragment = {args.role: {args.key_id: public_key}}
    _write_new(
        args.private_out,
        json.dumps(private_fragment, ensure_ascii=False, indent=2),
        private=True,
    )
    _write_new(
        args.public_out,
        json.dumps(public_fragment, ensure_ascii=False, indent=2),
        private=False,
    )
    fingerprint = hashlib.sha256(public_key.encode("ascii")).hexdigest()
    print(
        json.dumps(
            {
                "role": args.role,
                "key_id": args.key_id,
                "private_path": str(args.private_out.resolve()),
                "public_path": str(args.public_out.resolve()),
                "public_fingerprint": fingerprint,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
