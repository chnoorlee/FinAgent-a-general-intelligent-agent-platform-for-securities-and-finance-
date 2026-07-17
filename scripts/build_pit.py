import argparse
import json
import re

from finagent.config import Settings
from finagent.data.pit import build_pit_rows, write_pit_rows
from finagent.db import Database


def identifier(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_]+", value):
        raise ValueError(f"unsafe identifier: {value}")
    return value


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-table", action="append", required=True)
    parser.add_argument("--payload-columns", default="")
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    db = Database(Settings.from_env().db_url)
    payload_columns = [identifier(value) for value in args.payload_columns.split(",") if value]
    columns = ["symbol", "report_date", *payload_columns]
    source_rows = []
    for table in args.source_table:
        source_rows.extend(db.query(f"SELECT {','.join(columns)} FROM {identifier(table)}"))
    rows = build_pit_rows(source_rows, payload_columns)
    written = write_pit_rows(db, rows) if args.write else 0
    print(json.dumps({"pit_rows": len(rows), "written": written, "dry_run": not args.write}))


if __name__ == "__main__":
    main()
