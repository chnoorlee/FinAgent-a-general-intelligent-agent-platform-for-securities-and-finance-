import argparse
import json
from pathlib import Path

from finagent.sandbox.runner import DockerSandbox


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", default="finagent-mvp:local")
    parser.add_argument("--data-dir", default="data")
    args = parser.parse_args()
    data_dir = Path(args.data_dir)
    if not data_dir.is_dir():
        raise RuntimeError(f"sandbox data directory does not exist: {data_dir}")
    results: dict[str, object] = {}

    escape_file = data_dir / "sandbox_escape.csv"
    if escape_file.exists():
        escape_file.unlink()
    write_result = DockerSandbox(image=args.image, timeout_seconds=30, memory="256m").run(
        "import pandas as pd\npd.DataFrame({'x':[1]}).to_csv('/data/sandbox_escape.csv')",
        data_dir,
    )
    results["write_data_layer"] = {
        "blocked": write_result["status_code"] != 0 and not escape_file.exists(),
        **write_result,
    }

    try:
        DockerSandbox(image=args.image, timeout_seconds=2, memory="256m").run(
            "while True:\n    pass", data_dir
        )
    except Exception as exc:
        results["timeout"] = {"blocked": True, "reason": type(exc).__name__}
    else:
        results["timeout"] = {"blocked": False}

    memory_result = DockerSandbox(image=args.image, timeout_seconds=30, memory="64m").run(
        "x = bytearray(1024 * 1024 * 1024)\nprint(len(x))", data_dir
    )
    results["memory"] = {"blocked": memory_result["status_code"] != 0, **memory_result}

    legitimate = DockerSandbox(image=args.image, timeout_seconds=30, memory="256m").run(
        "import math\nprint(math.sqrt(9))", data_dir
    )
    results["legitimate"] = legitimate
    passed = all(bool(item["blocked"]) for item in results.values() if "blocked" in item)
    passed = passed and legitimate["status_code"] == 0 and legitimate["output"].strip() == "3.0"
    print(json.dumps({"passed": passed, "results": results}, ensure_ascii=False, indent=2))
    if not passed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
