# 生产部署运行手册

## 1. 账户与密钥

pyfinopen 原始表使用只读账户；`sys_*`、`agent_*`、`paper_*` 与 `news_document` 使用独立最小权限写账户。复制 `.env.example` 为 `.env`，填入 MySQL、DeepSeek、Embedding、pgvector 与高强度 API Key；不得提交 `.env`。

## 2. 数据库迁移

先在备份库按顺序执行：

```text
scripts/pyfinopen_agent_schema.sql
scripts/pyfinopen_runtime_schema.sql
```

回滚时逆序执行 runtime rollback，再执行 agent rollback。当前两套脚本已在一次性 MySQL 5.7 容器中验证为 20→12→0。

可用 `python scripts/test_mysql_schema.py` 在一次性 MySQL 5.7 容器中重复验证表数、InnoDB/utf8mb4 和逆序回滚；该命令不会连接或修改生产数据库。

## 3. 先实证、后映射

```powershell
python scripts/profile_database.py --output docs/tables_profile.md --exact-count
```

根据报告确认价格、复权因子、证券名称和申万行业的真实字段。未达到 99% 名称/行业覆盖率时，复权写入会硬拒绝；禁止用空行业继续跑风控。

```powershell
python scripts/build_qfq.py --price-table <price> --factor-table <factor> `
  --name-table <name_source> --name-column <name> `
  --industry-table <industry_source> --industry-column <industry> --write
python scripts/verify_qfq.py --actual <actual.csv> --reference <authority.csv>
python scripts/build_pit.py --source-table <balance> --source-table <income> `
  --source-table <cashflow> --payload-columns <mapped_columns> --write
python scripts/calc_factors.py --write
python scripts/clean_news.py --source-table stock_news_em --write
python scripts/embed_news.py
```

## 4. 启动与探针

```powershell
docker build -t finagent-mvp:local .
docker compose up -d --no-build
python -m finagent.cli readiness
```

生产镜像使用固定 Python 基础镜像 digest，并从 `requirements.lock.txt` 安装已验收的 Linux/Python 3.12 完整传递依赖；Windows 本地开发仍按 `requirements.txt` 与 `requirements-dev.txt` 安装。更新 lock 后必须重新执行全量测试、镜像健康探针和沙箱逃逸三测。

API 仅绑定 `127.0.0.1:8000`；公网访问必须置于 TLS、限流和访问审计网关后。live 模式使用 `FINAGENT_API_PRINCIPAL_KEYRING` 中的 token SHA-256 哈希进行实名角色授权，`operator` 必须与登录主体一致。容器应保持非 root、只读根文件系统、`cap_drop: ALL` 与 `no-new-privileges`；Kill Switch 文件放在可写数据卷 `data/.kill_switch`。

`/health` 只证明进程存活。`/ready` 中的 `ready` 是 `operational_ready` 的兼容别名，供容器编排判断服务与数据链是否可用；operational 失败时接口返回 HTTP 503，Docker HEALTHCHECK 也直接探测该接口。它不代表允许实盘。只有独立字段 `capital_ready` 才代表真实资金闸门，部署和告警不得把两者合并。该字段由角色签名资本证据动态计算，缺失、过期、代码指纹不一致或被篡改时均为 `false`，详情见 `docs/capital_gate_runbook.md`。

## 5. 调度和人工闸门

`python scripts/scheduler.py` 启动六阶段计划。状态原子写入 `data/scheduler_state.json`，进程重启后按严格阶段顺序恢复。日报初始为 `pending_review`；发布与下单分别需要命名操作员确认。调度器每 5 分钟扫描一次，超过 30 分钟仍未确认的报告会原子降级为 `auto_observation`，标注“未经人工确认”，且不能触发交易。也可手动执行 `python -m finagent.cli expire-reports --timeout-minutes 30`。live 模式只有周一的 `rebalance` 报告可进入模拟执行，其他交易日只更新观察报告。

## 6. 真实资金前置条件

逐项完成 `docs/go_live_checklist.md`。通用 `BrokerAdapter` 和签名 HTTP 网关客户端已经实现，但它不是某一家券商的合规接入证明。启用前必须按 `docs/broker_gateway_contract.md` 选定并实现券商侧执行网关，固定网关代码哈希，完成双人代码审计、sandbox 仿真、交易所规则和灾备演练，并把审计证据写入资本账本。

先计算安装包内执行代码指纹，并把返回的 `source_hash` 原样配置到 `FINAGENT_BROKER_ADAPTER_CODE_HASH`。适配器会在任何网络请求前重新计算并比对，代码变更后旧哈希不能继续使用：

```powershell
python -m finagent.execution.fingerprint
```

第一次接触真实券商网关时使用券商侧只读权限的独立 API key，保持 `FINAGENT_ALLOW_LIVE_TRADING=false`，只运行账户/行情预检；`--expected-host` 必须是 URL 中精确域名，输出应写入受限目录：

```powershell
python scripts/probe_broker_gateway.py --account <account> --symbol 600519 `
  --expected-host <exact-gateway-host> --samples 3 --output <secure/probe.json>
```

该预检不调用提交、查询订单、撤单或 webhook 方法，且只输出快照哈希；即使通过也不是资本证据，不能令 `capital_ready` 变为真。随后仍须在独立券商 sandbox 完成写操作场景和双人审计。

每笔 live 订单必须同时满足：`operational_ready=true`、`capital_ready=true`、Kill Switch 未触发、24 小时内发布的调仓报告、独立审批、30 秒内账户快照、5 秒内实时行情、连续竞价阶段、涨跌停价范围、实时价偏离不超过 2%，且目标仓位由报告权重和券商权益计算。新风险暴露还受 3% 日损失、100% 总敞口、120% 当日换手、20 笔在途订单和 50 笔当日订单的默认限制；所有阈值均进入策略指纹，变更后旧资本签字自动失效。

授权落库和真正 HTTP 发单之间会再次获取行情、账户、报告、审批和资本状态；市场阶段或账户仓位在这段时间变化时，订单会进入 `rejected`，不会沿用陈旧授权。启动后执行 `live-recover --confirm-live` 对账未知态；Kill Switch 触发时仍允许撤单，但 live 环境不允许经 API 清除，必须由投资与风控分别执行 `kill-clear-signoff`，再离线执行 `kill-clear --confirm-clear`。
