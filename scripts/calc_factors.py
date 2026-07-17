import argparse
import json

from finagent.config import Settings
from finagent.data.repository import Repository
from finagent.db import Database
from finagent.tools.factors import (
    compute_fundamental_factors,
    compute_price_factors,
    factor_rows,
    winsorized_zscores,
)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--date")
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    settings = Settings.from_env()
    db = Database(settings.db_url)
    repo = Repository(db)
    trade_date = args.date or repo.latest_trade_date()
    price_factors = compute_price_factors(repo.market_history(trade_date, 320))
    fundamental_factors = compute_fundamental_factors(
        db, price_factors.symbol.astype(str).tolist(), trade_date
    )
    factors = winsorized_zscores(
        price_factors.merge(fundamental_factors, on=["symbol", "trade_date"], how="left")
    )
    rows = factor_rows(factors)
    if args.write:
        db.execute("DELETE FROM sys_factor_daily WHERE trade_date=?", (trade_date,))
        db.executemany(
            """INSERT INTO sys_factor_daily
            (symbol,trade_date,factor_name,factor_value,data_hash) VALUES (?,?,?,?,NULL)""",
            rows,
        )
    print(json.dumps({"trade_date": trade_date, "factor_rows": len(rows), "written": args.write}))


if __name__ == "__main__":
    main()
