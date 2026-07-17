-- MySQL 5.7 / InnoDB / utf8mb4. Run on a backup database first.
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS sys_daily_price_qfq (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '自增主键',
  symbol VARCHAR(16) NOT NULL COMMENT '证券代码', trade_date DATE NOT NULL COMMENT '交易日',
  name VARCHAR(191) NULL COMMENT '当日证券名称，用于ST时点过滤',
  industry VARCHAR(191) NULL COMMENT '当日行业分类；缺历史时标记当前口径',
  open DECIMAL(18,6), high DECIMAL(18,6), low DECIMAL(18,6), close DECIMAL(18,6),
  volume DECIMAL(24,4), amount DECIMAL(24,4), adj_factor DECIMAL(24,10),
  src_updated_at DATETIME NULL COMMENT '源记录更新时间',
  PRIMARY KEY (id), UNIQUE KEY uk_qfq_symbol_date(symbol, trade_date), KEY idx_qfq_date(trade_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='前复权日K物化表';

CREATE TABLE IF NOT EXISTS sys_pit_financial (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  symbol VARCHAR(16) NOT NULL, report_date DATE NOT NULL, visible_date DATE NOT NULL,
  is_estimated TINYINT(1) NOT NULL DEFAULT 1, source VARCHAR(64) NOT NULL,
  payload JSON NULL COMMENT 'PIT时点可见的规范化科目',
  PRIMARY KEY(id), UNIQUE KEY uk_pit_symbol_report(symbol, report_date), KEY idx_pit_visible(symbol, visible_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='财报时点可见日历';

CREATE TABLE IF NOT EXISTS sys_factor_daily (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, symbol VARCHAR(16) NOT NULL, trade_date DATE NOT NULL,
  factor_name VARCHAR(128) NOT NULL, factor_value DECIMAL(30,10) NULL,
  data_hash CHAR(64) NULL COMMENT '输入数据哈希',
  PRIMARY KEY(id), UNIQUE KEY uk_factor(symbol, trade_date, factor_name), KEY idx_factor_date(trade_date, factor_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='版本化日频特征库';

CREATE TABLE IF NOT EXISTS agent_signal_registry (
  signal_id VARCHAR(191) NOT NULL, name VARCHAR(191) NOT NULL, owner_agent VARCHAR(128) NOT NULL,
  status ENUM('probation','active','decaying','retired') NOT NULL DEFAULT 'probation',
  ic DECIMAL(12,8), ir DECIMAL(12,8), created_at DATETIME NOT NULL,
  promoted_at DATETIME NULL, retired_at DATETIME NULL, perf_snapshot JSON NULL,
  PRIMARY KEY(signal_id), KEY idx_signal_status(status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='信号生命周期注册表';

CREATE TABLE IF NOT EXISTS agent_signal_value (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, signal_id VARCHAR(191) NOT NULL,
  trade_date DATE NOT NULL, symbol VARCHAR(16) NOT NULL, score DECIMAL(12,8) NOT NULL,
  raw_value DECIMAL(30,10) NULL, evidence_hash CHAR(64) NOT NULL,
  payload JSON NOT NULL COMMENT '完整SignalObject，补足原手册字段缺口',
  PRIMARY KEY(id), UNIQUE KEY uk_signal_value(signal_id, trade_date, symbol), KEY idx_signal_value_date(trade_date, symbol)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='每日标准信号值';

CREATE TABLE IF NOT EXISTS agent_anomaly_card (
  card_id VARCHAR(191) NOT NULL, observer VARCHAR(128) NOT NULL, anomaly_type VARCHAR(128) NOT NULL,
  scope VARCHAR(191) NOT NULL, description TEXT NOT NULL, evidence JSON NOT NULL,
  novelty_score DECIMAL(8,6) NOT NULL, created_at DATETIME NOT NULL,
  dedup_status VARCHAR(32) NOT NULL DEFAULT 'unique', PRIMARY KEY(card_id), KEY idx_card_created(created_at, observer)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='研究异常卡片';

CREATE TABLE IF NOT EXISTS agent_hypothesis (
  hyp_id VARCHAR(191) NOT NULL, card_id VARCHAR(191) NOT NULL, target VARCHAR(191) NOT NULL,
  direction VARCHAR(16) NOT NULL, window_days INT NOT NULL, falsify_condition TEXT NOT NULL,
  economic_logic TEXT NOT NULL, status ENUM('pending','testing','passed','rejected') NOT NULL,
  reject_reason TEXT NULL, created_at DATETIME NOT NULL, PRIMARY KEY(hyp_id), KEY idx_hyp_status(status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='可证伪假设档案';

CREATE TABLE IF NOT EXISTS agent_backtest_run (
  run_id VARCHAR(191) NOT NULL, hyp_id VARCHAR(191) NOT NULL, code_hash CHAR(64) NOT NULL,
  params JSON NOT NULL, oos_ic DECIMAL(12,8), oos_ir DECIMAL(12,8), turnover DECIMAL(12,8),
  capacity DECIMAL(24,4), robustness JSON NULL, artifact_path VARCHAR(512), created_at DATETIME NOT NULL,
  PRIMARY KEY(run_id), KEY idx_backtest_hyp(hyp_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='研究沙箱回测记录';

CREATE TABLE IF NOT EXISTS agent_funnel_snapshot (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, trade_date DATE NOT NULL, layer VARCHAR(64) NOT NULL,
  symbol VARCHAR(16) NOT NULL, meta JSON NOT NULL, PRIMARY KEY(id),
  UNIQUE KEY uk_funnel(trade_date, layer, symbol), KEY idx_funnel_date(trade_date, layer)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='六级漏斗快照';

CREATE TABLE IF NOT EXISTS agent_decision_archive (
  decision_id VARCHAR(191) NOT NULL, trace_id VARCHAR(64) NOT NULL, trade_date DATE NOT NULL,
  symbol VARCHAR(16) NOT NULL, rating ENUM('A','B','C') NOT NULL, final_score DECIMAL(12,8) NOT NULL,
  verdict_reason VARCHAR(512) NOT NULL, key_risk VARCHAR(512) NULL,
  bull_case JSON NOT NULL, bear_case JSON NOT NULL, signal_contrib JSON NOT NULL,
  post_return_20d DECIMAL(12,8) NULL, PRIMARY KEY(decision_id), KEY idx_decision_date(trade_date, rating)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='投委会裁决档案';

CREATE TABLE IF NOT EXISTS agent_daily_report (
  report_id VARCHAR(191) NOT NULL, trace_id VARCHAR(64) NOT NULL, trade_date DATE NOT NULL,
  content_md MEDIUMTEXT NOT NULL, stats JSON NOT NULL,
  status ENUM('pending_review','published','rejected','auto_observation') NOT NULL DEFAULT 'pending_review',
  created_at DATETIME NOT NULL, confirmed_by VARCHAR(191) NULL, confirmed_at DATETIME NULL,
  PRIMARY KEY(report_id), UNIQUE KEY uk_report_date(trade_date), KEY idx_report_status(status, trade_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='日频选股报告与HITL状态';

CREATE TABLE IF NOT EXISTS agent_trace_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT, trace_id VARCHAR(64) NOT NULL, agent_name VARCHAR(128) NOT NULL,
  event_type VARCHAR(64) NOT NULL DEFAULT 'agent', model VARCHAR(128) NULL,
  input_summary TEXT NULL, output_summary TEXT NULL, prompt_tokens INT NOT NULL DEFAULT 0,
  completion_tokens INT NOT NULL DEFAULT 0, latency_ms INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL, created_at DATETIME(6) NOT NULL,
  PRIMARY KEY(id), KEY idx_trace(trace_id, id), KEY idx_agent_created(agent_name, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='Agent与工具调用审计轨迹';
