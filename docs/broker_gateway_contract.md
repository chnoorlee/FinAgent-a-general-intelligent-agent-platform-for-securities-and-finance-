# 券商执行网关契约

## 边界

FinAgent 不直接加载券商客户端、交易密码或私钥，而是通过独立审计的 HTTPS 执行网关发单。网关负责把统一订单映射到指定券商 API，并负责交易所时段、涨跌停、可卖数量、资金冻结、柜台错误码和灾备切换。FinAgent 负责资本闸门、组合目标、交易前风控、实名审批、幂等键、状态机及审计账本。

这份契约是接入规范，不是某家券商已经验收的证明。未完成 sandbox 双人审计时，必须保持 `FINAGENT_ALLOW_LIVE_TRADING=false`。

## 适配器运行时指纹

`FINAGENT_BROKER_ADAPTER_CODE_HASH` 不是人工声明值。它必须等于当前安装包中 `finagent/execution/*.py` 全部源码的确定性 SHA-256：

```powershell
python -m finagent.execution.fingerprint
```

签名 HTTP 适配器在构造时重新计算该值；配置值不一致会在任何网络请求之前拒绝启动。每次修改执行模型、风控协调器、状态机或 HTTP 客户端后，都必须重新生成指纹、重新跑 sandbox 验收并由两名复核人签署新的 `broker_audit` 证据。券商侧网关仍需用独立构建版本和制品 digest 审计，不能用 FinAgent 适配器指纹代替。

## 请求认证

所有请求只允许 HTTPS，禁止自动跟随重定向。请求头为：

- `X-FinAgent-Key`：网关分配的 API key；
- `X-FinAgent-Timestamp`：UTC Unix 秒；
- `Idempotency-Key`：下单使用 `client_order_id`，撤单使用 `cancel:<client_order_id>`，账户查询使用 `account_id`，行情查询使用证券代码；
- `X-FinAgent-Signature`：下述材料的 HMAC-SHA256 十六进制摘要。

签名材料使用换行拼接：

```text
timestamp
UPPERCASE_METHOD
request_path
sha256(raw_body)
idempotency_key
```

JSON 请求体必须 UTF-8、键排序、无多余空白。网关需验证时间偏差、签名、API key、幂等键与请求体哈希，并在相同幂等键重复请求时返回同一券商订单，不得创建第二笔订单。

## HTTP 接口

### `GET /v1/accounts/{account_id}`

返回最新账户快照：

```json
{
  "account_id": "acct-live",
  "cash": "9000000.00",
  "buying_power": "8500000.00",
  "equity": "10000000.00",
  "day_start_equity": "10100000.00",
  "open_order_notional": "120000.00",
  "open_order_count": 2,
  "today_order_count": 4,
  "today_turnover_notional": "360000.00",
  "positions": [
    {"symbol": "600519", "quantity": 100, "market_value": "170000.00"}
  ],
  "sequence": 901,
  "broker_timestamp": "2026-07-17T09:30:01+08:00"
}
```

`broker_timestamp` 必须含时区；默认超过 30 秒的快照不能用于新订单。日初权益、在途订单和当日换手字段必须覆盖该账户通过所有交易终端产生的活动，不能只统计 FinAgent 订单。

### `GET /v1/quotes/{symbol}`

返回券商或交易所授权行情源的当前快照：

```json
{
  "symbol": "600519",
  "last_price": "100.00",
  "previous_close": "99.00",
  "upper_limit": "108.90",
  "lower_limit": "89.10",
  "halted": false,
  "is_st": false,
  "market_phase": "continuous",
  "trading_date": "2026-07-17",
  "sequence": 88,
  "broker_timestamp": "2026-07-17T09:31:02+08:00"
}
```

`market_phase` 取值为 `preopen`、`continuous`、`lunch_break`、`closing_auction`、`closed`。当前执行策略只允许 `continuous`；行情默认不得超过 5 秒，交易日必须是系统时区的当前日期。限价同时受实时价偏离、交易所涨跌停价、停牌和 ST 状态约束。

### `POST /v1/orders`

只接受限价单。A 股买入数量必须为 100 股整数倍；卖出允许清理不足一手的零股。核心字段为 `client_order_id`、`account_id`、`symbol`、`side`、`order_type=limit`、`quantity`、`limit_price`、`source_decision_id`、`capital_scope_hash` 与带时区的 `submitted_at`。

### `GET /v1/orders/{client_order_id}`

按客户端订单号查询，用于进程启动和网络超时后的状态恢复。

### `POST /v1/orders/{client_order_id}/cancel`

撤销未终结订单。Kill Switch 触发后仍必须允许撤单。

订单接口统一返回：

```json
{
  "client_order_id": "live_0123456789abcdef0123456789abcdef",
  "broker_order_id": "broker-001",
  "status": "partially_filled",
  "requested_quantity": 500,
  "filled_quantity": 100,
  "average_fill_price": "100.12",
  "sequence": 8,
  "broker_timestamp": "2026-07-17T09:31:02+08:00",
  "rejection_reason": null
}
```

状态集合为 `created`、`submitting`、`accepted`、`partially_filled`、`filled`、`cancel_pending`、`canceled`、`rejected`、`unknown`。`sequence` 对同一订单必须单调递增；相同序号只能重放完全相同的快照。

## 异步回报

网关向 FinAgent `POST /broker/webhook`，请求体为 `{"event_id":"...","snapshot":{...}}`。请求头使用 `X-FinAgent-Timestamp` 和 `X-FinAgent-Signature`，签名材料为 `timestamp + "." + raw_body` 的 HMAC-SHA256。超过配置时间窗、签名错误、schema 错误、相同序号内容冲突或非法状态跳转均被拒绝。

## 错误语义和恢复

- 401/403：认证失败，禁止自动降级；
- 404：订单、账户或行情不存在；
- 409/422：确定性业务拒单，订单进入 `rejected`；
- 429/5xx/网络超时：可重试。下单响应未知时必须先按 `client_order_id` 查询；仍无法确定则进入 `unknown`，由 `live-recover --confirm-live` 对账，禁止盲目重发新订单号。

## 上线验收

至少覆盖资本闸门要求的十六项：限价、撤单、部分成交、断线恢复、重复回报、拒单、涨跌停、买入手数/卖出零股、Kill Switch、日终对账、账户快照、实时行情、行情过期、交易阶段、日损失、敞口与换手限制；另需演练乱序回报和灾备切换。两名不同复核人需确认无未关闭严重问题，并把适配器名称、代码 SHA-256、网关构建版本和 sandbox 原始证据写入 `broker_audit` 资本证据。

在写入资本证据前，可先做严格只读连通性预检。此时必须使用券商侧仅授权账户/行情读取的独立 API key，设置 `FINAGENT_MODE=live`、保持 `FINAGENT_ALLOW_LIVE_TRADING=false`，并显式钉住预期域名：

```powershell
python scripts/probe_broker_gateway.py --account <account> --symbol 600519 `
  --expected-host <exact-gateway-host> --samples 3 --output <secure/probe.json>
```

探针只调用 `GET /v1/accounts/{account_id}` 与 `GET /v1/quotes/{symbol}`；域名、HTTPS、运行时指纹或禁止下单开关任一不符时，会在首次读取前失败。产物不写账户号、余额或持仓，只保存不可逆快照哈希、时效、序列与延迟。它的 `capital_evidence` 永远为 `false`，不得改名或包装成 `broker_audit`。
