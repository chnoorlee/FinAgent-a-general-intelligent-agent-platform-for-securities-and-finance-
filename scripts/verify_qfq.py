import argparse

import pandas as pd

from finagent.data.qfq import continuity_error


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--actual", required=True)
    parser.add_argument("--reference", required=True)
    parser.add_argument("--max-error", type=float, default=0.001)
    args = parser.parse_args()
    errors = continuity_error(pd.read_csv(args.actual), pd.read_csv(args.reference))
    worst = float(errors.absolute_error.max())
    print(errors.sort_values("absolute_error", ascending=False).head(20).to_string(index=False))
    print({"max_absolute_return_error": worst, "passed": worst < args.max_error})
    if worst >= args.max_error:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
