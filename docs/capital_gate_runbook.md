# 资本闸门证据运行手册

## 目标与边界

资本闸门不预测收益，也不保证未来盈利。它只在真实样本外、连续模拟盘对账、券商适配器审计和三方签字均有可验证证据时，允许 `capital_ready` 变为真。`operational_ready=true` 永远不能替代资本授权。

证据写入 `capital_gate_evidence` 追加式账本。每条记录包含前序哈希、内容哈希、签名密钥 ID 和角色 Ed25519 签名；应用没有更新或删除接口。任何历史内容、顺序或签名被修改，整条资本链都会失效。

## 密钥隔离

离线为五个角色分别生成 Ed25519 密钥对：

- automation：每日自动对账任务；
- investment：投资负责人；
- risk：风控负责人和真实样本外证据；
- data：数据负责人；
- broker_audit：券商适配器审计人。

每个角色在独立安全终端执行一次；命令拒绝覆盖已有文件，且不会把私钥打印到标准输出：

```powershell
python scripts/generate_capital_keypair.py --role risk --key-id risk-2026q3 `
  --private-out <secure/risk-private.json> --public-out <public/risk-public.json>
```

服务进程只加载 `FINAGENT_CAPITAL_PUBLIC_KEYRING`，其 JSON 结构为 `{"role":{"key-id":"base64-public-key"}}`。执行某一角色的写入命令时，临时加载只包含该角色的 `FINAGENT_CAPITAL_SIGNING_KEYS`，结构为 `{"role":{"key_id":"key-id","private_key":"base64-private-key"}}`。不同角色不得共享运行账户，也不得把五把私钥同时加载到服务或同一交互终端。公钥环可同时保留新旧 key ID，因此轮换不会破坏历史验签；正式机构环境仍应把私钥签名迁移到 KMS/HSM。

## 证据顺序

### 1. 真实样本外

先执行 `capital-status` 读取 `deployed_strategy_hash`，再复制 `config/capital_evidence/real_oos.example.json`，填入这个精确指纹、不可变真实数据集 ID 和完整成本后指标。指纹覆盖当前 FinAgent 决策代码、模型版本、因子/风险参数及线上成本配置；任何相关变更都会使旧样本外证据失效。闸门要求至少 120 日、Sharpe≥0.8、最大回撤≤20%、绝对收益为正且跑赢基准，回测交易成本和滑点不得低于线上配置，并证明印花税、幸存者偏差、PIT 和参数冻结均已处理。

```powershell
python -m finagent.cli capital-record --gate real_oos --date 2026-07-17 `
  --file <real-oos.json> --attester <risk-lead>
```

### 2. 每日模拟盘对账

从独立纸面券商或仿真网关导出当日账户、持仓和订单 JSON，格式见 `paper_statement.example.json`。系统自行计算现金、权益、持仓、订单和事件差异；CLI 使用方不能直接填写“差异为零”。

```powershell
python -m finagent.cli capital-reconcile --date 2026-07-17 `
  --file <broker-paper-statement.json> --attester paper-reconciliation-job
```

闸门只承认行情表最新连续 60 个交易日均有已完成且零差异的记录。补写旧日期、缺日、非零差异或未完成会保持失败。

### 3. BrokerAdapter 双人审计

配置 `FINAGENT_BROKER_ADAPTER_NAME`，运行 `python -m finagent.execution.fingerprint`，把实际安装包返回的 `source_hash` 同时填入 `FINAGENT_BROKER_ADAPTER_CODE_HASH` 和审计 JSON。该指纹覆盖 `finagent/execution/*.py`；运行时不一致会拒绝构造适配器。审计 JSON 必须来自 broker sandbox，包含两个不同实名复核人、无未关闭严重问题，并至少覆盖限价、撤单、部分成交、断线重连、重复回报、拒单、涨跌停、手数、Kill Switch、对账、账户快照、实时行情、行情过期、交易阶段、日损失以及敞口/换手限制十六个场景。`scripts/probe_broker_gateway.py` 的只读预检产物明确不是本项证据。

```powershell
python -m finagent.cli capital-record --gate broker_audit --date 2026-07-17 `
  --file <broker-audit.json> --attester <audit-lead>
```

### 4. 三方签字

先执行 `capital-status`。系统根据当前样本外证据、最新 60 日对账和 Broker 审计生成 `capital_scope_hash`。投资、风控、数据三方必须各自在自己的密钥环境中签署同一个范围；任一前置证据变化都会产生新范围并使旧签字失效。

```powershell
python -m finagent.cli capital-signoff --role investment --operator <name> --comment <approval>
python -m finagent.cli capital-signoff --role risk --operator <name> --comment <approval>
python -m finagent.cli capital-signoff --role data --operator <name> --comment <approval>
```

### 5. 最终检查

```powershell
python -m finagent.cli capital-status
python -m finagent.cli readiness
```

只有 live 模式运行检查通过、证据账本完整且五项证据检查全部为真时，`capital_ready` 才会为真。模板中的占位值不是验收证据，不得直接用于生产签字。

## Kill Switch 解除

live 环境可由 `risk_operator` 随时触发 Kill Switch，新订单立即禁止，但撤单和查询仍可执行。API 不提供 live 清除能力。故障处理完毕后，先读取当前 Kill Switch 文件哈希，投资负责人和风控负责人分别用各自 Ed25519 私钥对相同 `clearance_id`、当前事件哈希及解除意见签字：

```powershell
python -m finagent.cli kill-clear-signoff --role investment `
  --clearance-id <incident-id> --operator <investment-name> --comment <reason>
python -m finagent.cli kill-clear-signoff --role risk `
  --clearance-id <incident-id> --operator <risk-name> --comment <reason>
python -m finagent.cli kill-clear --clearance-id <incident-id> --confirm-clear
```

两名签字人必须不同，证据账本必须完整，且两份签字必须绑定当前 Kill Switch 事件。再次触发会生成新的唯一事件和文件哈希，旧签字不能重放。

## 实盘订单执行

资本闸门通过只是发单必要条件之一。每笔订单还需通过报告时效、独立交易审批、账户快照时效、目标仓位、购买力、流动性、ST/停牌/重大负面、价格笼子及行业暴露检查。具体网关协议见 `docs/broker_gateway_contract.md`；订单事件写入跨订单全局 SHA-256 链，完整性失败会关闭 `operational_ready`。
