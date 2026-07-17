import argparse
import json
import re

import pandas as pd

from finagent.config import Settings
from finagent.data.news_cleaning import clean_news_frame
from finagent.db import Database


def identifier(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_]+", value):
        raise ValueError(f"unsafe identifier: {value}")
    return value


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source-table", default="stock_news_em")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    db = Database(Settings.from_env().db_url)
    limit = f" LIMIT {max(args.limit, 0)}" if args.limit else ""
    rows = db.query(
        f"""SELECT news_id,symbol,title,summary,publish_time,source
        FROM {identifier(args.source_table)} ORDER BY publish_time{limit}"""
    )
    cleaned, stats = clean_news_frame(pd.DataFrame(rows))
    if args.write:
        for item in cleaned.to_dict("records"):
            db.execute("DELETE FROM news_document WHERE news_id=?", (item["news_id"],))
            db.execute(
                """INSERT INTO news_document
                (news_id,symbol,title,summary,publish_time,source,raw_title) VALUES (?,?,?,?,?,?,?)""",
                (
                    item["news_id"],
                    item["symbol"],
                    item["title"],
                    item["summary"],
                    str(item["publish_time"]),
                    item["source"],
                    item["raw_title"],
                ),
            )
    stats["written"] = len(cleaned) if args.write else 0
    print(json.dumps(stats, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
