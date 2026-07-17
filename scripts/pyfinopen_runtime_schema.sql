-- Runtime extension for MySQL 5.7 / InnoDB / utf8mb4.
-- Apply after pyfinopen_agent_schema.sql on a backed-up database.
SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS news_document (
  news_id VARCHAR(191) NOT NULL,
  symbol VARCHAR(16) NOT NULL,
  title TEXT NOT NULL,
  summary MEDIUMTEXT NOT NULL,
  publish_time DATETIME NOT NULL,
  source VARCHAR(191) NOT NULL,
  raw_title TEXT NULL,
  PRIMARY KEY(news_id),
  KEY idx_news_lookup(symbol, publish_time)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='清洗后的新闻检索入口';

CREATE TABLE IF NOT EXISTS paper_account (
  account_id VARCHAR(64) NOT NULL,
  cash DECIMAL(24,6) NOT NULL,
  equity DECIMAL(24,6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY(account_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='模拟交易账户';

CREATE TABLE IF NOT EXISTS paper_position (
  account_id VARCHAR(64) NOT NULL,
  symbol VARCHAR(16) NOT NULL,
  quantity BIGINT NOT NULL,
  avg_price DECIMAL(18,6) NOT NULL,
  PRIMARY KEY(account_id, symbol)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='模拟交易持仓';

CREATE TABLE IF NOT EXISTS trade_approval (
  source_decision_id VARCHAR(191) NOT NULL,
  approved_by VARCHAR(191) NOT NULL,
  approved_at DATETIME(6) NOT NULL,
  PRIMARY KEY(source_decision_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='下单前人工审批凭据';

CREATE TABLE IF NOT EXISTS paper_order (
  order_id VARCHAR(191) NOT NULL,
  account_id VARCHAR(64) NOT NULL,
  trace_id VARCHAR(64) NOT NULL,
  symbol VARCHAR(16) NOT NULL,
  side ENUM('buy','sell') NOT NULL,
  quantity BIGINT NOT NULL,
  price DECIMAL(18,6) NOT NULL,
  status VARCHAR(32) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  source_decision_id VARCHAR(191) NOT NULL,
  PRIMARY KEY(order_id),
  UNIQUE KEY uk_paper_order_decision(source_decision_id),
  KEY idx_paper_order_account(account_id),
  KEY idx_paper_order_trace(trace_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='幂等模拟订单';

CREATE TABLE IF NOT EXISTS capital_gate_evidence (
  evidence_id VARCHAR(191) NOT NULL,
  gate_name VARCHAR(64) NOT NULL,
  evidence_date DATE NOT NULL,
  status VARCHAR(16) NOT NULL,
  payload MEDIUMTEXT NOT NULL,
  attested_by VARCHAR(191) NOT NULL,
  attested_role VARCHAR(32) NOT NULL,
  key_id VARCHAR(64) NOT NULL,
  prev_hash CHAR(64) NOT NULL,
  evidence_hash CHAR(64) NOT NULL,
  signature VARCHAR(128) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY(evidence_id),
  UNIQUE KEY uk_capital_evidence_hash(evidence_hash),
  KEY idx_capital_gate_date(gate_name, evidence_date, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='追加式资本闸门证据哈希链';

CREATE TABLE IF NOT EXISTS live_order (
  client_order_id VARCHAR(191) NOT NULL,
  broker_order_id VARCHAR(191) NULL,
  account_id VARCHAR(64) NOT NULL,
  source_decision_id VARCHAR(191) NOT NULL,
  report_id VARCHAR(191) NOT NULL,
  trace_id VARCHAR(64) NOT NULL,
  symbol VARCHAR(16) NOT NULL,
  side ENUM('buy','sell') NOT NULL,
  order_type VARCHAR(16) NOT NULL,
  quantity BIGINT NOT NULL,
  limit_price DECIMAL(18,6) NOT NULL,
  filled_quantity BIGINT NOT NULL DEFAULT 0,
  average_fill_price DECIMAL(18,6) NULL,
  status VARCHAR(32) NOT NULL,
  last_broker_sequence BIGINT NOT NULL DEFAULT 0,
  capital_scope_hash CHAR(64) NOT NULL,
  capital_evidence_head CHAR(64) NOT NULL,
  initiated_by VARCHAR(191) NOT NULL,
  approved_by VARCHAR(191) NOT NULL,
  adapter_name VARCHAR(191) NOT NULL,
  adapter_code_hash CHAR(64) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY(client_order_id),
  UNIQUE KEY uk_live_order_decision(source_decision_id),
  KEY idx_live_order_broker(broker_order_id),
  KEY idx_live_order_status(status, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='资本授权快照绑定的真实订单';

CREATE TABLE IF NOT EXISTS live_order_event (
  id BIGINT NOT NULL AUTO_INCREMENT,
  event_id VARCHAR(191) NOT NULL,
  client_order_id VARCHAR(191) NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  from_status VARCHAR(32) NOT NULL,
  to_status VARCHAR(32) NOT NULL,
  broker_sequence BIGINT NULL,
  payload MEDIUMTEXT NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  prev_hash CHAR(64) NOT NULL,
  event_hash CHAR(64) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY(id),
  UNIQUE KEY uk_live_event_id(event_id),
  UNIQUE KEY uk_live_event_hash(event_hash),
  KEY idx_live_event_order(client_order_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='真实订单追加式状态事件链';

INSERT IGNORE INTO paper_account(account_id,cash,equity,updated_at)
VALUES ('demo',10000000,10000000,UTC_TIMESTAMP(6));
