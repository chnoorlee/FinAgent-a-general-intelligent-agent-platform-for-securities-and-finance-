import argparse
import json

from finagent.config import Settings
from finagent.data.profiler import DatabaseProfiler
from finagent.db import Database


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", default="docs/tables_profile.md")
    parser.add_argument("--exact-count", action="store_true")
    args = parser.parse_args()
    settings = Settings.from_env()
    result = DatabaseProfiler(Database(settings.db_url)).run(args.output, args.exact_count)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
