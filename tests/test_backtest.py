import pandas as pd
import pytest

from finagent.data.repository import Repository
from finagent.research.backtest import CrossSectionalBacktester, _performance


def test_window_drawdown_includes_first_loss():
    values = _performance(pd.Series([-0.1, -0.1, 0.2]), pd.Series([0.0, 0.0, 0.0]))
    assert values.max_drawdown == pytest.approx(0.19)


def test_backtest_is_next_session_and_cost_aware(demo_db):
    repo = Repository(demo_db)
    market = repo.market_history(repo.latest_trade_date(), 500)
    no_cost = CrossSectionalBacktester(top_n=10, transaction_cost_bps=0, slippage_bps=0).run(market)
    with_cost = CrossSectionalBacktester(top_n=10, transaction_cost_bps=20, slippage_bps=10).run(
        market
    )
    assert no_cost.ledger
    assert all(item["effective_date"] > item["signal_date"] for item in no_cost.ledger)
    assert with_cost.full.total_return <= no_cost.full.total_return + 1e-12
    assert with_cost.out_of_sample.days > 0
