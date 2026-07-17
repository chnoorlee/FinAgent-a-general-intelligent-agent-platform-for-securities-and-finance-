from __future__ import annotations

import argparse
import json
from pathlib import Path

from finagent.prompt_evals import validate_prompt_eval_suite

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate runtime prompt contracts and eval cases")
    parser.add_argument("--cases", type=Path, default=PROJECT_ROOT / "evals" / "prompt_cases.yaml")
    parser.add_argument("--prompts", type=Path, default=PROJECT_ROOT / "prompts")
    args = parser.parse_args()
    result = validate_prompt_eval_suite(args.cases, args.prompts)
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["valid"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
