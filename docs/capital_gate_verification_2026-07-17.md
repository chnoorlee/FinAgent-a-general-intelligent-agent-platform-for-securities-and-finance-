# FinAgent 资本闸门与部署验收报告

验收日期：2026-07-17  
验收对象：基于 `FinAgent项目构建手册.md` 的当前工作区、官方 MySQL 5.7 一次性实例及 `finagent-mvp:local` Linux 镜像。

## 结论

当前版本已具备可重复构建、模拟运行、研究回测、人工审批、运行就绪检查和默认拒绝的真实资金授权基础。资本授权不再是硬编码布尔值，而是由防篡改证据账本动态计算。

当前没有真实收益或实盘授权证据，因此本机状态正确保持为：

- `operational_ready=true`
- `capital_ready=false`
- `capital_ledger_integrity=true`
- `capital_evidence_count=0`

这证明部署与安全闸门可运行，不证明策略未来盈利，也不授权真实下单。

## 可重复验收结果

| 验收项 | 结果 | 当前证据 |
|---|---|---|
| 格式与静态检查 | 通过 | Ruff format 检查 87 个文件；Ruff lint 全部通过 |
| Python 编译 | 通过 | `python -m compileall -q finagent scripts` |
| Prompt 契约 | 通过 | 7 个运行时 Prompt、35 个 normal/missing/injection/conflict/boundary 案例 |
| 单元与集成测试 | 通过 | 54/54 |
| Python 依赖一致性 | 通过 | `pip check` 无损坏依赖 |
| MySQL 5.7 DDL | 通过 | 主表 12、总表 18；全部 InnoDB/utf8mb4；回滚 18→12→0 |
| SQLite 兼容迁移 | 通过 | 旧 `paper_order` 自动补 `account_id`，旧资本表自动补 `key_id` |
| Linux 镜像 | 通过 | `finagent-mvp:local`，镜像 ID `sha256:49dbcb98e6f29155d99ba73c3316cdadd9ee43ca8457b55a71e58753522807ae` |
| 容器探针 | 通过 | `/ready` HTTP 200；容器状态 `healthy` |
| 容器权限 | 通过 | 用户 `finagent`、只读根文件系统、`cap_drop=ALL`、`no-new-privileges` |
| 研究沙箱 | 通过 | 数据层写逃逸、超时和超内存均被拦截；合法计算正常完成 |

## 资本闸门安全性质

- 证据使用全局 SHA-256 前序哈希链和 Ed25519 角色签名；服务只需公钥即可验证，五类角色私钥可独立保管。
- 真实样本外证据必须绑定当前 `deployed_strategy_hash`；指纹覆盖决策代码、模型版本、风险参数与成本配置，版本变化会使旧证据失效。
- 回测交易成本与滑点不得低于线上配置，且必须包含印花税、幸存者偏差控制、PIT 和样本外参数冻结声明。
- 模拟盘差异由内部账本与外部 statement 自动计算，订单和持仓按 `account_id` 隔离；最新 60 个行情交易日必须全部零差异。
- BrokerAdapter 审计必须绑定配置中的适配器代码哈希、两个不同复核人及十类异常场景。
- 投资、风控、数据三方必须对同一 `capital_scope_hash` 分别签字；任一前置证据变化都会使旧签字失效。
- 测试覆盖证据篡改、未知公钥、错误策略指纹、低估成本、非零对账差异、跨账户订单隔离和证据变更后签字失效。

## 当前资本阻断项

以下均为真实外部证据，不能由 demo 或合成数据替代：

1. pyfinopen 真实数据库字段映射、数据质量和全市场覆盖率验收；
2. 绑定当前部署指纹且通过硬门槛的真实样本外回测；
3. 连续 60 个真实交易日的独立模拟盘逐日零差异对账；
4. 选定真实券商、实现 BrokerAdapter 并完成 sandbox 双人审计；
5. 投资、风控、数据三方对最终相同证据范围独立签字；
6. 小资金灰度、成交质量、容量、漂移与止损/停机观察期。

本机合成回测此前总收益约 1.61%，同期等权基准约 11.77%，样本外仅 109 日，因此不满足赚钱证明或资本授权标准。

## 复跑命令

```powershell
python -m ruff format --check finagent scripts tests
python -m ruff check finagent scripts tests
python scripts/validate_prompt_evals.py
python -m pytest -q
python scripts/test_mysql_schema.py
python -m finagent.cli capital-status
docker build -t finagent-mvp:local .
docker compose up -d --force-recreate --no-build
python scripts/test_sandbox.py --image finagent-mvp:local --data-dir data
```

资本证据的生成、密钥隔离和签署顺序见 `docs/capital_gate_runbook.md`。
