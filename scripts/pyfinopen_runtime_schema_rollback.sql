-- Destructive. Execute only on a validated backup database with explicit approval.
DROP TABLE IF EXISTS live_order_event;
DROP TABLE IF EXISTS live_order;
DROP TABLE IF EXISTS capital_gate_evidence;
DROP TABLE IF EXISTS paper_order;
DROP TABLE IF EXISTS trade_approval;
DROP TABLE IF EXISTS paper_position;
DROP TABLE IF EXISTS paper_account;
DROP TABLE IF EXISTS news_document;
