from __future__ import annotations

import hashlib
import json
from pathlib import Path


def broker_adapter_source_hash() -> str:
    """Hash the complete installed execution package used by the broker boundary."""
    root = Path(__file__).resolve().parent
    digest = hashlib.sha256()
    for source in sorted(root.glob("*.py")):
        relative = source.relative_to(root).as_posix()
        digest.update(relative.encode("utf-8"))
        digest.update(b"\0")
        digest.update(source.read_bytes())
        digest.update(b"\0")
    return digest.hexdigest()


def main() -> int:
    print(
        json.dumps(
            {
                "adapter": "signed-http-gateway",
                "source_hash": broker_adapter_source_hash(),
                "scope": "finagent/execution/*.py",
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
