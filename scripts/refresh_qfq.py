import argparse
import json

from finagent.config import Settings
from finagent.data.qfq import build_qfq_database
from finagent.db import Database


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--price-table", default="market_data_history")
    parser.add_argument("--factor-table", default="stock_adjust_factor")
    parser.add_argument("--name-table")
    parser.add_argument("--name-symbol-column", default="symbol")
    parser.add_argument("--name-column", default="name")
    parser.add_argument("--industry-table")
    parser.add_argument("--industry-symbol-column", default="symbol")
    parser.add_argument("--industry-column", default="industry")
    parser.add_argument("--min-metadata-coverage", type=float, default=0.99)
    parser.add_argument("--sessions", type=int, default=60)
    parser.add_argument("--batch-size", type=int, default=100)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    result = build_qfq_database(
        Database(Settings.from_env().db_url),
        price_table=args.price_table,
        factor_table=args.factor_table,
        name_table=args.name_table,
        name_symbol_column=args.name_symbol_column,
        name_column=args.name_column,
        industry_table=args.industry_table,
        industry_symbol_column=args.industry_symbol_column,
        industry_column=args.industry_column,
        min_metadata_coverage=args.min_metadata_coverage,
        sessions=args.sessions,
        batch_size=args.batch_size,
        write=args.write,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
