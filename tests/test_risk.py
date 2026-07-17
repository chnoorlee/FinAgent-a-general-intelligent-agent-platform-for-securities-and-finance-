from finagent.agents.risk_agent import build_portfolio, veto_reasons


def candidate(index, industry="电子", **overrides):
    value = {
        "symbol": f"{600000 + index:06d}",
        "industry": industry,
        "rating": "A",
        "final_score": 1 - index / 100,
        "amount_20d": 100_000_000,
        "vol_percentile": 0.5,
        "major_negative": False,
        "halted": False,
        "is_st": False,
    }
    value.update(overrides)
    return value


def test_veto_rules_cover_liquidity_and_status():
    reasons = veto_reasons(candidate(1, amount_20d=1, is_st=True, halted=True))
    assert len(reasons) == 3


def test_portfolio_enforces_symbol_and_industry_caps():
    items = [candidate(i, industry=f"行业{i % 6}") for i in range(30)]
    result = build_portfolio(items)
    assert len(result["positions"]) == 20
    assert all(item["weight"] <= 0.05 + 1e-9 for item in result["positions"])
    assert all(weight <= 0.20 + 1e-9 for weight in result["industry_weights"].values())
    assert abs(sum(item["weight"] for item in result["positions"]) - 1) < 1e-8


def test_concentrated_industry_keeps_cash_instead_of_breaking_limit():
    result = build_portfolio([candidate(i) for i in range(10)])
    assert len(result["positions"]) == 4
    assert result["cash_weight"] == 0.8
