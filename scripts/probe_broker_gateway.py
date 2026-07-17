from __future__ import annotations

import argparse
import json
from pathlib import Path

from finagent.broker_probe import run_read_only_broker_probe
from finagent.config import Settings
from finagent.execution.http_adapter import SignedHttpBrokerAdapter


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run a strictly read-only signed broker gateway preflight"
    )
    parser.add_argument("--account", required=True)
    parser.add_argument("--symbol", required=True)
    parser.add_argument("--expected-host", required=True)
    parser.add_argument("--samples", type=int, default=3)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(f"refusing to overwrite probe artifact: {args.output}")
    settings = Settings.from_env()
    adapter = SignedHttpBrokerAdapter(settings)
    result = run_read_only_broker_probe(
        settings,
        adapter,
        account_id=args.account,
        symbol=args.symbol,
        expected_host=args.expected_host,
        samples=args.samples,
    )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(result, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(
        json.dumps(
            {
                "passed": result["passed"],
                "read_only": True,
                "output": str(args.output.resolve()),
                "adapter_source_hash": result["adapter"]["source_hash"],
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    return 0 if result["passed"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
