from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest

from finagent.config import Settings
from finagent.execution.adapter import BrokerRejectedError, BrokerUncertainStateError
from finagent.execution.coordinator import (
    apply_broker_snapshot,
    cancel_live_order,
    process_broker_webhook,
    recover_live_orders,
    submit_live_order,
    verify_live_order_ledger,
)
from finagent.execution.models import (
    BrokerAccountSnapshot,
    BrokerOrderSnapshot,
    BrokerPosition,
    BrokerQuoteSnapshot,
    BrokerWebhookEvent,
    LiveOrderRequest,
    MarketPhase,
    OrderStatus,
)
from finagent.harness.budget import KillSwitch
from finagent.readiness import runtime_readiness

ADAPTER_HASH = "a" * 64
SCOPE_HASH = "b" * 64
EVIDENCE_HEAD = "0" * 64
TEST_NOW = datetime(2026, 7, 13, 1, tzinfo=UTC)


class FakeBrokerAdapter:
    name = "signed-http-gateway"
    code_hash = ADAPTER_HASH

    def __init__(self) -> None:
        self.submit_calls = 0
        self.get_calls = 0
        self.cancel_calls = 0
        self.quote_calls = 0
        self.submit_error: Exception | None = None
        self.webhook_event: BrokerWebhookEvent | None = None
        self.last_request: LiveOrderRequest | None = None
        self.account = BrokerAccountSnapshot(
            account_id="acct-live",
            cash=Decimal("10000000"),
            buying_power=Decimal("10000000"),
            equity=Decimal("10000000"),
            day_start_equity=Decimal("10000000"),
            open_order_notional=Decimal("0"),
            open_order_count=0,
            today_order_count=0,
            today_turnover_notional=Decimal("0"),
            positions=[],
            sequence=7,
            broker_timestamp=TEST_NOW,
        )
        self.quote = BrokerQuoteSnapshot(
            symbol="600519",
            last_price=Decimal("100"),
            previous_close=Decimal("99"),
            upper_limit=Decimal("110"),
            lower_limit=Decimal("90"),
            halted=False,
            is_st=False,
            market_phase=MarketPhase.CONTINUOUS,
            trading_date=TEST_NOW.date(),
            sequence=11,
            broker_timestamp=TEST_NOW,
        )
        self.revalidation_quote: BrokerQuoteSnapshot | None = None

    def get_account(self, account_id: str) -> BrokerAccountSnapshot:
        assert account_id == self.account.account_id
        return self.account

    def get_quote(self, symbol: str) -> BrokerQuoteSnapshot:
        self.quote_calls += 1
        quote = (
            self.revalidation_quote
            if self.quote_calls > 1 and self.revalidation_quote
            else self.quote
        )
        if quote.symbol != symbol:
            return quote.model_copy(update={"symbol": symbol})
        return quote

    def submit_order(self, order: LiveOrderRequest) -> BrokerOrderSnapshot:
        self.submit_calls += 1
        self.last_request = order
        if self.submit_error:
            raise self.submit_error
        return self.snapshot(order.client_order_id, OrderStatus.ACCEPTED, sequence=1)

    def get_order(self, client_order_id: str) -> BrokerOrderSnapshot:
        self.get_calls += 1
        return self.snapshot(client_order_id, OrderStatus.ACCEPTED, sequence=1)

    def cancel_order(self, client_order_id: str) -> BrokerOrderSnapshot:
        self.cancel_calls += 1
        return self.snapshot(client_order_id, OrderStatus.CANCELED, sequence=2)

    def verify_webhook(self, headers: dict[str, str], body: bytes) -> BrokerWebhookEvent:
        assert headers["verified"] == "yes"
        assert body
        if not self.webhook_event:
            raise AssertionError("test webhook event was not configured")
        return self.webhook_event

    def snapshot(
        self,
        client_order_id: str,
        status: OrderStatus,
        *,
        sequence: int,
        filled_quantity: int = 0,
    ) -> BrokerOrderSnapshot:
        quantity = self.last_request.quantity if self.last_request else 5_000
        if status == OrderStatus.FILLED:
            filled_quantity = quantity
        return BrokerOrderSnapshot(
            client_order_id=client_order_id,
            broker_order_id="broker-001",
            status=status,
            requested_quantity=quantity,
            filled_quantity=filled_quantity,
            average_fill_price=(Decimal("100") if filled_quantity else None),
            sequence=sequence,
            broker_timestamp=datetime(2026, 7, 13, 1, 1, tzinfo=UTC),
        )


def _settings(db_url: str, tmp_path) -> Settings:
    return Settings(
        mode="live",
        db_url=db_url,
        allow_live_trading=True,
        kill_switch_path=tmp_path / ".kill-switch",
        broker_adapter_name="signed-http-gateway",
        broker_adapter_code_hash=ADAPTER_HASH,
        broker_gateway_url="https://broker-gateway.example.test",
        broker_gateway_api_key="api-key-12345678",
        broker_gateway_api_secret="api-secret-1234567890",
        broker_webhook_secret="webhook-secret-123456",
    )


def _seed_authorized_decision(db) -> None:
    trade_date = "2026-07-13"
    db.execute(
        """INSERT INTO agent_decision_archive
        (decision_id,trace_id,trade_date,symbol,rating,final_score,verdict_reason,
         key_risk,bull_case,bear_case,signal_contrib,post_return_20d)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            "dec_live_001",
            "trace-live-report",
            trade_date,
            "600519",
            "A",
            0.9,
            "approved target",
            "valuation",
            "[]",
            "[]",
            "[]",
            None,
        ),
    )
    db.execute(
        """INSERT INTO agent_daily_report
        (report_id,trace_id,trade_date,content_md,stats,status,created_at,confirmed_by,
         confirmed_at) VALUES (?,?,?,?,?,?,?,?,?)""",
        (
            "rpt_live_001",
            "trace-live-report",
            trade_date,
            "approved rebalance",
            json.dumps({"report_type": "rebalance"}),
            "published",
            "2026-07-13T00:00:00",
            "portfolio_manager",
            "2026-07-13T00:01:00",
        ),
    )
    db.execute(
        "INSERT INTO agent_funnel_snapshot(trade_date,layer,symbol,meta) VALUES (?,?,?,?)",
        (
            trade_date,
            "portfolio",
            "600519",
            json.dumps(
                {
                    "weight": 0.05,
                    "close": 100,
                    "amount_20d": 100_000_000,
                    "major_negative": False,
                    "halted": False,
                    "is_st": False,
                }
            ),
        ),
    )
    db.execute(
        "INSERT INTO trade_approval(source_decision_id,approved_by,approved_at) VALUES (?,?,?)",
        ("dec_live_001", "risk_approver", "2026-07-13T00:02:00+00:00"),
    )


def _authorization(monkeypatch, *, capital_ready: bool = True) -> None:
    monkeypatch.setattr("finagent.execution.coordinator._utc_now", lambda: TEST_NOW)
    monkeypatch.setattr(
        "finagent.execution.coordinator._execution_authorization",
        lambda settings, db: {
            "operational_ready": True,
            "capital_ready": capital_ready,
            "capital_scope_hash": SCOPE_HASH,
            "capital_evidence_head": EVIDENCE_HEAD,
        },
    )


def _seed_second_authorized_decision(db) -> None:
    db.execute(
        """INSERT INTO agent_decision_archive
        (decision_id,trace_id,trade_date,symbol,rating,final_score,verdict_reason,
         key_risk,bull_case,bear_case,signal_contrib,post_return_20d)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            "dec_live_002",
            "trace-live-report",
            "2026-07-13",
            "600000",
            "A",
            0.88,
            "second approved target",
            "liquidity",
            "[]",
            "[]",
            "[]",
            None,
        ),
    )
    db.execute(
        "INSERT INTO agent_funnel_snapshot(trade_date,layer,symbol,meta) VALUES (?,?,?,?)",
        (
            "2026-07-13",
            "portfolio",
            "600000",
            json.dumps(
                {
                    "weight": 0.04,
                    "close": 100,
                    "amount_20d": 100_000_000,
                    "major_negative": False,
                    "halted": False,
                    "is_st": False,
                }
            ),
        ),
    )
    db.execute(
        "INSERT INTO trade_approval(source_decision_id,approved_by,approved_at) VALUES (?,?,?)",
        ("dec_live_002", "risk_approver_two", "2026-07-13T00:03:00+00:00"),
    )


def _submit(demo_db, settings, adapter, operator="trader_one"):
    return submit_live_order(
        demo_db,
        settings,
        adapter,
        source_decision_id="dec_live_001",
        account_id="acct-live",
        limit_price=Decimal("100"),
        initiated_by=operator,
        trace_id="trace-live-order",
    )


def test_live_order_is_denied_while_capital_gate_is_closed(demo_db, tmp_path, monkeypatch) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch, capital_ready=False)
    adapter = FakeBrokerAdapter()

    with pytest.raises(PermissionError, match="capital evidence gate is closed"):
        _submit(demo_db, _settings(demo_db.url, tmp_path), adapter)

    assert adapter.submit_calls == 0
    assert demo_db.scalar("SELECT COUNT(*) FROM live_order") == 0


def test_live_submission_is_weight_derived_audited_and_idempotent(
    demo_db, tmp_path, monkeypatch
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    settings = _settings(demo_db.url, tmp_path)

    first = _submit(demo_db, settings, adapter)
    second = _submit(demo_db, settings, adapter)

    assert first["status"] == "accepted"
    assert int(first["quantity"]) == 5_000
    assert first["side"] == "buy"
    assert first["capital_scope_hash"] == SCOPE_HASH
    assert second["client_order_id"] == first["client_order_id"]
    assert adapter.submit_calls == 1
    assert adapter.last_request and adapter.last_request.quantity == 5_000
    assert verify_live_order_ledger(demo_db) == (True, [])


def test_live_submission_requires_role_separation_and_price_collar(
    demo_db, tmp_path, monkeypatch
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    settings = _settings(demo_db.url, tmp_path)

    with pytest.raises(PermissionError, match="must be different"):
        _submit(demo_db, settings, adapter, operator="risk_approver")
    with pytest.raises(PermissionError, match="price collar"):
        submit_live_order(
            demo_db,
            settings,
            adapter,
            source_decision_id="dec_live_001",
            account_id="acct-live",
            limit_price=Decimal("105"),
            initiated_by="trader_one",
            trace_id="trace-live-order",
        )
    assert adapter.submit_calls == 0


def test_stale_report_account_and_future_approval_are_rejected(
    demo_db, tmp_path, monkeypatch
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    settings = _settings(demo_db.url, tmp_path)

    monkeypatch.setattr(
        "finagent.execution.coordinator._utc_now",
        lambda: TEST_NOW + timedelta(hours=settings.max_live_report_age_hours + 1),
    )
    with pytest.raises(PermissionError, match="report is stale"):
        _submit(demo_db, settings, adapter)

    monkeypatch.setattr("finagent.execution.coordinator._utc_now", lambda: TEST_NOW)
    adapter.account = adapter.account.model_copy(
        update={
            "broker_timestamp": TEST_NOW
            - timedelta(seconds=settings.broker_account_max_age_seconds + 1)
        }
    )
    with pytest.raises(PermissionError, match="account snapshot is stale"):
        _submit(demo_db, settings, adapter)

    adapter.account = adapter.account.model_copy(update={"broker_timestamp": TEST_NOW})
    demo_db.execute(
        "UPDATE trade_approval SET approved_at=? WHERE source_decision_id=?",
        ((TEST_NOW + timedelta(seconds=1)).isoformat(), "dec_live_001"),
    )
    with pytest.raises(PermissionError, match="published-report window"):
        _submit(demo_db, settings, adapter)
    assert adapter.submit_calls == 0


@pytest.mark.parametrize(
    ("quote_updates", "limit_price", "error"),
    [
        (
            {"broker_timestamp": TEST_NOW - timedelta(seconds=6)},
            Decimal("100"),
            "quote snapshot is stale",
        ),
        (
            {"trading_date": TEST_NOW.date() - timedelta(days=1)},
            Decimal("100"),
            "current trading date",
        ),
        (
            {"market_phase": MarketPhase.CLOSED},
            Decimal("100"),
            "continuous trading",
        ),
        ({"halted": True}, Decimal("100"), "halted or ST"),
        ({"upper_limit": Decimal("101")}, Decimal("102"), "exchange price limits"),
    ],
)
def test_live_quote_freshness_session_and_exchange_limits_are_enforced(
    demo_db,
    tmp_path,
    monkeypatch,
    quote_updates,
    limit_price,
    error,
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    adapter.quote = adapter.quote.model_copy(update=quote_updates)

    with pytest.raises(PermissionError, match=error):
        submit_live_order(
            demo_db,
            _settings(demo_db.url, tmp_path),
            adapter,
            source_decision_id="dec_live_001",
            account_id="acct-live",
            limit_price=limit_price,
            initiated_by="trader_one",
            trace_id="trace-live-order",
        )

    assert adapter.submit_calls == 0
    assert demo_db.scalar("SELECT COUNT(*) FROM live_order") == 0


@pytest.mark.parametrize(
    ("account_updates", "error"),
    [
        (
            {"equity": Decimal("9600000"), "day_start_equity": Decimal("10000000")},
            "daily loss limit",
        ),
        (
            {
                "open_order_notional": Decimal("9600000"),
                "open_order_count": 1,
            },
            "gross exposure",
        ),
        (
            {"open_order_notional": Decimal("1"), "open_order_count": 20},
            "open-order limit",
        ),
        (
            {"today_order_count": 50, "today_turnover_notional": Decimal("1")},
            "daily order-count limit",
        ),
        (
            {
                "today_order_count": 1,
                "today_turnover_notional": Decimal("11600000"),
            },
            "daily turnover limit",
        ),
    ],
)
def test_account_loss_exposure_order_and_turnover_limits_are_enforced(
    demo_db,
    tmp_path,
    monkeypatch,
    account_updates,
    error,
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    adapter.account = adapter.account.model_copy(update=account_updates)

    with pytest.raises(PermissionError, match=error):
        _submit(demo_db, _settings(demo_db.url, tmp_path), adapter)

    assert adapter.submit_calls == 0
    assert demo_db.scalar("SELECT COUNT(*) FROM live_order") == 0


def test_daily_loss_limit_still_allows_a_risk_reducing_sell(demo_db, tmp_path, monkeypatch) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    adapter.account = adapter.account.model_copy(
        update={
            "equity": Decimal("9600000"),
            "day_start_equity": Decimal("10000000"),
            "positions": [
                BrokerPosition(
                    symbol="600519",
                    quantity=6_000,
                    market_value=Decimal("600000"),
                )
            ],
        }
    )

    order = _submit(demo_db, _settings(demo_db.url, tmp_path), adapter)

    assert order["status"] == "accepted"
    assert order["side"] == "sell"
    assert int(order["quantity"]) == 1_200
    assert adapter.last_request and adapter.last_request.side.value == "sell"


def test_market_change_between_authorization_and_network_submit_is_rejected(
    demo_db, tmp_path, monkeypatch
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    adapter.revalidation_quote = adapter.quote.model_copy(
        update={"market_phase": MarketPhase.CLOSED}
    )

    order = _submit(demo_db, _settings(demo_db.url, tmp_path), adapter)

    assert order["status"] == "rejected"
    assert adapter.quote_calls == 2
    assert adapter.submit_calls == 0
    event = demo_db.one("SELECT * FROM live_order_event WHERE event_type='pre_submit_risk_veto'")
    assert event is not None
    assert "continuous trading" in event["payload"]
    assert verify_live_order_ledger(demo_db) == (True, [])


def test_live_events_form_one_global_hash_chain_across_orders(
    demo_db, tmp_path, monkeypatch
) -> None:
    _seed_authorized_decision(demo_db)
    _seed_second_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    settings = _settings(demo_db.url, tmp_path)

    first = _submit(demo_db, settings, adapter)
    second = submit_live_order(
        demo_db,
        settings,
        adapter,
        source_decision_id="dec_live_002",
        account_id="acct-live",
        limit_price=Decimal("100"),
        initiated_by="trader_two",
        trace_id="trace-live-order-two",
    )

    events = demo_db.query("SELECT * FROM live_order_event ORDER BY id")
    second_first_index = next(
        index
        for index, event in enumerate(events)
        if event["client_order_id"] == second["client_order_id"]
    )
    assert second_first_index > 0
    assert events[second_first_index]["prev_hash"] == events[second_first_index - 1]["event_hash"]
    assert first["client_order_id"] != second["client_order_id"]
    assert verify_live_order_ledger(demo_db) == (True, [])


def test_uncertain_submission_is_persisted_then_recovered(demo_db, tmp_path, monkeypatch) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    adapter.submit_error = BrokerUncertainStateError("timeout after write")
    settings = _settings(demo_db.url, tmp_path)

    with pytest.raises(BrokerUncertainStateError):
        _submit(demo_db, settings, adapter)
    row = demo_db.one("SELECT * FROM live_order") or {}
    assert row["status"] == "unknown"

    recovered = recover_live_orders(demo_db, adapter)
    assert recovered[0]["status"] == "accepted"
    assert adapter.get_calls == 1
    assert verify_live_order_ledger(demo_db) == (True, [])


def test_definitive_broker_rejection_is_persisted_as_terminal(
    demo_db, tmp_path, monkeypatch
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    adapter.submit_error = BrokerRejectedError("exchange price-limit rejection")

    result = _submit(demo_db, _settings(demo_db.url, tmp_path), adapter)

    assert result["status"] == "rejected"
    assert adapter.submit_calls == 1
    assert verify_live_order_ledger(demo_db) == (True, [])


def test_kill_switch_and_post_trade_industry_limit_block_new_exposure(
    demo_db, tmp_path, monkeypatch
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    settings = _settings(demo_db.url, tmp_path)
    switch = KillSwitch(settings.kill_switch_path)
    switch.engage("emergency")
    with pytest.raises(PermissionError, match="kill switch"):
        _submit(demo_db, settings, adapter)
    switch.clear()

    adapter.account = adapter.account.model_copy(
        update={
            "positions": [
                BrokerPosition(
                    symbol="600009",
                    quantity=19_000,
                    market_value=Decimal("1900000"),
                )
            ]
        }
    )
    with pytest.raises(PermissionError, match="industry exposure"):
        _submit(demo_db, settings, adapter)
    assert adapter.submit_calls == 0


def test_cancel_remains_available_when_kill_switch_is_engaged(
    demo_db, tmp_path, monkeypatch
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    settings = _settings(demo_db.url, tmp_path)
    order = _submit(demo_db, settings, adapter)
    KillSwitch(settings.kill_switch_path).engage("emergency")

    canceled = cancel_live_order(
        demo_db,
        settings,
        adapter,
        str(order["client_order_id"]),
        requested_by="risk_operator",
    )

    assert canceled["status"] == "canceled"
    assert adapter.cancel_calls == 1
    assert verify_live_order_ledger(demo_db) == (True, [])


def test_webhook_sequence_deduplication_and_tamper_detection(
    demo_db, tmp_path, monkeypatch
) -> None:
    _seed_authorized_decision(demo_db)
    _authorization(monkeypatch)
    adapter = FakeBrokerAdapter()
    settings = _settings(demo_db.url, tmp_path)
    order = _submit(demo_db, settings, adapter)
    client_order_id = str(order["client_order_id"])
    partial = adapter.snapshot(
        client_order_id,
        OrderStatus.PARTIALLY_FILLED,
        sequence=2,
        filled_quantity=1_000,
    )
    adapter.webhook_event = BrokerWebhookEvent(event_id="broker-event-2", snapshot=partial)

    first = process_broker_webhook(demo_db, adapter, {"verified": "yes"}, b"event")
    duplicate = process_broker_webhook(demo_db, adapter, {"verified": "yes"}, b"event")
    stale = apply_broker_snapshot(
        demo_db,
        adapter.snapshot(client_order_id, OrderStatus.ACCEPTED, sequence=1),
    )

    assert first["status"] == "partially_filled"
    assert duplicate["status"] == "partially_filled"
    assert stale["status"] == "partially_filled"
    with pytest.raises(ValueError, match="conflicting"):
        apply_broker_snapshot(
            demo_db,
            adapter.snapshot(
                client_order_id,
                OrderStatus.PARTIALLY_FILLED,
                sequence=2,
                filled_quantity=2_000,
            ),
        )
    filled = apply_broker_snapshot(
        demo_db,
        adapter.snapshot(client_order_id, OrderStatus.FILLED, sequence=3),
    )
    assert filled["status"] == "filled"
    assert verify_live_order_ledger(demo_db) == (True, [])

    demo_db.execute("UPDATE live_order_event SET payload='{}' WHERE event_id='broker-event-2'")
    integrity, errors = verify_live_order_ledger(demo_db)
    assert integrity is False
    assert "payload hash mismatch" in errors[0]
    assert runtime_readiness(Settings(db_url=demo_db.url), demo_db)["operational_ready"] is False
