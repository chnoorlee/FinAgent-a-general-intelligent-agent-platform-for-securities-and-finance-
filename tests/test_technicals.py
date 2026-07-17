import numpy as np
import pandas as pd

from finagent.tools.technicals import technical_indicators


def test_technical_indicators_have_expected_last_values():
    close = pd.Series(np.linspace(10, 20, 100))
    frame = pd.DataFrame(
        {"close": close, "high": close * 1.01, "low": close * 0.99, "volume": 1000}
    )
    out = technical_indicators(frame)
    assert np.isclose(out.ma_20.iloc[-1], close.tail(20).mean(), rtol=0, atol=1e-12)
    assert out.boll_upper.iloc[-1] > out.boll_mid.iloc[-1]
    assert 0 <= out.rsi_14.iloc[-1] <= 100 or np.isnan(out.rsi_14.iloc[-1])
