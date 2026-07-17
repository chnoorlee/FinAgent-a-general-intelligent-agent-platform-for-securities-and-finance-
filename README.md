# FinAgent 多 Agent 机构级选股系统

FinAgent 把 A 股日频选股拆成可审计的规则计算、受约束的 LLM 判断、独立风控、样本外回测和模拟执行。项目可在没有外部服务时运行完整 demo；生产模式接入现有 pyfinopen MySQL 5.7 与 DeepSeek。

> 重要边界：本项目不能、也不会保证盈利。它提供的是产生并验证超额收益假设的工程系统。任何真实资金启用前，必须通过样本外、交易成本、至少 60 个交易日模拟盘、数据新鲜度和人工审批五道闸门。

## 五分钟运行

```powershell
Copy-Item .env.example .env
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
.\.venv\Scripts\python -m finagent.cli bootstrap-demo
.\.venv\Scripts\python -m finagent.cli run-daily
.\.venv\Scripts\python -m finagent.cli publish-report --operator <your-name>
.\.venv\Scripts\python -m finagent.cli paper-demo --confirm --operator <your-name>
.\.venv\Scripts\python -m finagent.cli backtest
.\.venv\Scripts\python -m pytest
```

也可以直接运行 `python scripts/demo_e2e.py`，完成造数、日报、人工发布（demo 自动确认）、模拟下单和持仓快照。

## 生产接入

1. 按 `.env.example` 配置 `PYFINOPEN_*`、`DEEPSEEK_API_KEY`。live API 必须使用 `scripts/generate_api_principal.py` 生成实名、分角色 token 哈希环；服务端不保存 token 明文。
2. 先在备份库依次执行 `scripts/pyfinopen_agent_schema.sql` 与 `scripts/pyfinopen_runtime_schema.sql`，核验后再执行生产库。
3. 运行 `python -m finagent.cli readiness`；`operational_ready` 表示服务与数据链可运行，`capital_ready` 才表示真实资金授权。资本闸门从 Ed25519 角色签名证据账本动态计算；当前本机因无真实样本外/60 日模拟盘/三方签字/经审计 BrokerAdapter 证据而为 `false`，不能用配置开关绕过。
4. 启动 `docker compose up --build -d`，API 只绑定本机 127.0.0.1；公网访问应置于 TLS/API 网关后。
5. 首期只启用报告与模拟盘。代码已包含带 HTTPS/HMAC、幂等恢复、回报验签、全局订单审计链和双人熔断解除的通用执行内核；在选定券商执行网关并完成 sandbox 双人审计前，`FINAGENT_ALLOW_LIVE_TRADING` 必须保持 `false`。

券商接入时先生成已安装执行内核的运行时指纹，再在保持禁止下单的条件下运行只读预检。预检仅调用账户与行情查询，产物只保留快照哈希，不是 `broker_audit` 资本证据：

```powershell
python -m finagent.execution.fingerprint
# 将 source_hash 填入 FINAGENT_BROKER_ADAPTER_CODE_HASH，并保持：
# FINAGENT_MODE=live
# FINAGENT_ALLOW_LIVE_TRADING=false
python scripts/probe_broker_gateway.py --account <account> --symbol 600519 `
  --expected-host <exact-gateway-host> --samples 3 --output <secure/probe.json>
```

## 核心命令

```text
python -m finagent.pipelines.hello --symbol 600519
python -m finagent.cli run-daily --date 2026-07-14
python -m finagent.cli replay <trace_id>
python -m finagent.cli backtest --top-n 20
python -m finagent.cli expire-reports --timeout-minutes 30
python -m finagent.cli serve
python scripts/scheduler.py --run-once --date 2026-07-14
python scripts/validate_prompt_evals.py
python -m finagent.cli capital-status
python -m finagent.cli live-status
python -m finagent.execution.fingerprint
python scripts/generate_api_principal.py --name <name> --role <role> `
  --token-out <secure/token.txt> --fragment-out <secure/principal.json>
```

详细设计见 `docs/architecture.md`，生产步骤见 `docs/deployment_runbook.md`，券商接口见 `docs/broker_gateway_contract.md`，资本证据流程见 `docs/capital_gate_runbook.md`，逐项证据见 `docs/acceptance_matrix.md`，最新本机验收结果见 `docs/live_execution_verification_2026-07-17.md`，收益验证纪律见 `docs/profit_validation.md`，上线清单见 `docs/go_live_checklist.md`。
