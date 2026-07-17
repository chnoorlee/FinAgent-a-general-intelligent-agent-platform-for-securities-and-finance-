-- Destructive. Execute only on the validated backup database unless explicitly approved.
DROP TABLE IF EXISTS agent_trace_log;
DROP TABLE IF EXISTS agent_daily_report;
DROP TABLE IF EXISTS agent_decision_archive;
DROP TABLE IF EXISTS agent_funnel_snapshot;
DROP TABLE IF EXISTS agent_backtest_run;
DROP TABLE IF EXISTS agent_hypothesis;
DROP TABLE IF EXISTS agent_anomaly_card;
DROP TABLE IF EXISTS agent_signal_value;
DROP TABLE IF EXISTS agent_signal_registry;
DROP TABLE IF EXISTS sys_factor_daily;
DROP TABLE IF EXISTS sys_pit_financial;
DROP TABLE IF EXISTS sys_daily_price_qfq;
