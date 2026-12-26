<div align="center">

<h1>FinAgent</h1>

沪深京 A 股全市场行情与多智能体投研平台

<h2><a href="https://finagent-desk.vercel.app/">打开 FinAgent 投研工作台 ↗</a></h2>

[finagent-desk.vercel.app](https://finagent-desk.vercel.app/)

[全市场行情](https://finagent-desk.vercel.app/#market) · [AI 深度评分](https://finagent-desk.vercel.app/#desk) · [智能选股](https://finagent-desk.vercel.app/#screen) · [组合风险](https://finagent-desk.vercel.app/#risk) · [策略回测](https://finagent-desk.vercel.app/#test) · [研究日报](https://finagent-desk.vercel.app/#report) · [DeepSeek 深度解读](https://finagent-desk.vercel.app/#map) · [GitHub Pages 备用站](https://chnoorlee.github.io/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/)

<a href="https://finagent-desk.vercel.app/"><img src="docs/finagent-preview.jpg" width="100%" alt="FinAgent 投研工作台，展示 2026 年 12 月 25 日收盘行情及 DeepSeek 解读。点击打开主站。"></a>

[![CI](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/ci.yml/badge.svg)](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/ci.yml)
[![Python](https://img.shields.io/badge/python-3.11%20%7C%203.12-blue)](https://www.python.org/)
[![License](https://img.shields.io/badge/license-Proprietary-red)](#许可与免责声明)

[English](README.md) | 简体中文

</div>

---

## 目录

- [概述](#概述)
- [系统架构](#系统架构)
- [快速开始](#快速开始)
- [项目结构](#项目结构)
- [核心模块](#核心模块)
  - [多智能体流水线](#多智能体流水线)
  - [量化筛选漏斗](#量化筛选漏斗)
  - [独立风控](#独立风控)
  - [资本闸门](#资本闸门)
  - [熔断机制](#熔断机制)
  - [执行内核](#执行内核)
- [CLI 命令参考](#cli-命令参考)
- [API 接口](#api-接口)
- [生产部署](#生产部署)
- [开发指南](#开发指南)
- [文档索引](#文档索引)
- [许可与免责声明](#许可与免责声明)

---

## 概述

FinAgent 是一个**可审计的机构级多智能体 A 股选股系统**，将日频选股拆解为：规则化的量化计算 → 受约束的 LLM 判断 → 独立风控 → 样本外回测 → 模拟执行，最终产出可解释、可追溯的投资假设。

系统设计为两个隔离闭环：

- **生产闭环**：仅消费已注册信号，受资本闸门约束、独立风控把关、多方人工签字。
- **研究闭环**：在只读沙箱中提出并验证新信号；通过样本外评估后才可注册进入生产。

**⚠️ 重要声明**：本项目是一个用于产生和验证超额收益假设的工程系统，不能、也不会保证盈利。任何真实资金启用前，必须通过五道强制闸门：样本外验证、真实交易成本核算、≥60 个交易日模拟盘、数据新鲜度检查、多方人工审批。

---

## 系统架构

```
pyfinopen → 前复权/特征/PIT → T0 漏斗 → 受约束 Agent → 多空裁决
     │                                                      │
     ├── 研究沙箱 → 样本外评估 → 信号注册 ──────────────────┘
                                                            │
                                           独立风控 → 日报 → 模拟下单
                                                            │
                              资本证据 + 双人审批 + 熔断机制 → 签名券商网关
```

### 设计原则

| 原则 | 实现方式 |
|------|---------|
| **关注点分离** | 规则引擎计算、LLM 判断、风控把关、人工审批，各司其职 |
| **全程可追溯** | 每次决策绑定 `trace_id`，支持完整回放 |
| **资本闸门** | Ed25519 多签密码学证据账本，不可通过配置绕过 |
| **纵深防御** | 熔断、持仓上限、敞口限制、数据过期拒绝、逐单审计链 |
| **幂等性** | 订单提交、模拟对账、日频运行均为幂等操作 |

### 多智能体决策流

```text
宏观Agent → 基本面Agent → 技术面Agent → 情绪Agent
        └──────────── 辩论Agent (LLM) ──────────────┘
                            │
                    风控Agent (组合构建)
                            │
                    生成日报 → HITL 审批 → 模拟/实盘执行
```

每个 Agent 产出结构化的 `SignalObject`，附带证据哈希。辩论 Agent 使用温度分层的 LLM 工作流（Tier-1：`deepseek-chat`；Tier-2：`deepseek-reasoner`）综合冲突信号，生成统一排序。

---

## 快速开始

### 在线投研工作台

[打开沪深京 A 股行情](https://finagent-desk.vercel.app/)。首页支持按代码、名称或拼音首字母搜索，按交易所、板块和涨跌状态筛选，点击股票查看快照和日线。自选列表存在当前浏览器，CSV 导出包含筛选后的所有页。

- 巨潮资讯提供候选代码。目录获取失败时可沿用最多七个自然日内核验过的目录，页面标明目录日期，期间可能遗漏新股。只使用对应交易日的报价。腾讯财经批量报价，缺失或异常时向新浪财经重查。每只股票标明来源及北京时间。无成交和未获报价单列，两者都不参与涨跌统计。候选代码可能尚未上市。
- 工作日北京时间 09:30 至 16:30，前台行情页每 3 分钟检查一次更新。Vercel 缓存 120 秒，分批报价可能延迟。日线优先走 Vercel 缓存，失败后尝试直连腾讯财经和东方财富。备用复权日线使用新浪财经复权因子，与收盘快照核对。个股图表也可显示经腾讯报价核对、标明“不复权”的新浪日线。

#### 评分、选股和回测

- [AI 深度评分](https://finagent-desk.vercel.app/#desk)和[智能选股](https://finagent-desk.vercel.app/#screen)从沪深京当日有收盘记录的全部 A 股中筛选。最近 61 个交易日均有成交且前复权日线通过校验的股票才参与评分。在“未评分”中可以查到排除原因。盘中行情和收盘评分的日期可能不同。复权行情取自腾讯财经、东方财富或新浪财经日线及逐期复权因子，并与收盘快照核对。
- [岭回归模型](scripts/alpha.mjs)用 20 日与 60 日动量、20 日波动率、60 日最大回撤和相对成交量，学习未来 5 个交易日的收益排名。90 分表示模型信号约处于当日合格股票的第 90 百分位，分数不代表上涨概率。
- [策略回测](https://finagent-desk.vercel.app/#test)在每周首个交易日收盘后，仅用当时已兑现的收益训练并排名。下个交易日收盘按前 20 只等权调仓，买入和卖出各计 25 个基点成本。缺成交时暂停交易，持仓按末次价格估值。最后 30% 的持有日用于滚动样本外评估，基准为沪深 300 价格指数。[组合风险](https://finagent-desk.vercel.app/#risk)展示最新目标权重，可能与回测期末持仓不同。
- 使用当前股票目录回溯，未还原历史退市股票，存在幸存者偏差。复权价格修订和缺失估值可能影响结果，也未模拟涨跌停排队、整手约束和市场冲击。网站仅供研究，不支持下单。下文的本地 Python 示例独立运行。

#### 云端更新与数据保留

- 工作日北京时间 16:23 计划启动[收盘采集](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/quotes.yml)，17:07 补采遗漏的收盘数据。新研究结果发布后会自动刷新 GitHub Pages 备份。采集成功后触发[全市场研究任务](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/research.yml)，仅在有新收盘数据时计算。云端任务在内存中处理最多 520 个交易日的行情，只发布精简结果，本机无需建立历史行情库。17:35 再检查一次，已计算的日期自动跳过。
- [滚动存储](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/releases/tag/finagent-rolling)为行情和研究各保留最多两份文件。新数据通过校验后覆盖较早的一份，保留上一份可用结果。采集或校验失败时仍显示原日期。该规则仅针对滚动文件，随站备用快照、Git 历史和独立的 DeepSeek 存档另行保留。
- 在[DeepSeek 深度解读](https://finagent-desk.vercel.app/#map)按代码、名称或拼音首字母检索沪深京 A 股。点选股票才核对资料并按需生成。浏览、搜索、刷新不会请求模型。解读独立于评分、选股和回测，AI 可能出错。
- 东方财富和新浪财经提供新闻、公告与资金数据，财报指标取自东方财富。新闻取近 90 日、公告取近 180 日，各最多 3 条。页面标明来源、链接、北京时间或原始日期，单独标注收盘后出现的资料。模型接收公开标题、日期、披露指标、资金统计及可用行情指标。标题可能包含公司名称，未读取文章和公告全文。
- 财报展示最近披露的年内累计营收、归母净利润及同比。主力净流入为行情对应交易日的数据商估算，不能识别交易者。缺少报价时仅分析可核验的公开资料。缺项单独标明，四类资料均不可用时不调用模型。
- 再次点选时，五分钟内可复用资料。服务实例最多保留 64 份资料，浏览器内存最多保留 12 条解读。私有缓存保存解读及输入摘要，不保存原始新闻列表。相同股票、收盘日与解读依据可复用，下一收盘日首次生成时清空旧解读。私有缓存最多 256 条，按写入顺序淘汰，停止写入 10 天后过期。全站按北京时间每天最多发起 240 次新请求，每个网络地址每分钟最多 6 次、每天最多 60 次。失败计入额度，缓存命中不计，模型调用不自动重试。费用取决于实际用量。

- 模型凭据仅供 `finagent-model` 环境的受保护分支 `finagent-inference` 使用。修改生成逻辑时须单独审核并同步该分支。每日结果写入 `finagent-reports`，由主分支工作流验证后发布。公开页面使用白名单打包，未附带行情历史库或密钥。
- 网站供研究验证。收费运营和行情再分发需要单独核实授权、合规要求与托管条件。详见 [GitHub Pages 限制](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) 和 [上交所交易规则](https://www.sse.com.cn/lawandrules/sselawsrules2025/trade/universal/c/c_20260424_10816492.shtml)。

#### 发布和更新

- [Vercel 主站](https://finagent-desk.vercel.app/)提供[行情](https://finagent-desk.vercel.app/api/market)、[评分和回测](https://finagent-desk.vercel.app/api/study)及[个股解读](https://finagent-desk.vercel.app/#map)。GitHub Pages 与主站共用按需解读接口和缓存。
- 这份本机仓库已设置 `git config --local core.hooksPath .githooks`。其他克隆可在检查已有钩子后用同一命令启用。正常提交到 `main` 时，提交后钩子执行网站测试、发布目录和远端检查，通过后自动推送该提交。它不会暂存文件。设置 `FINAGENT_SKIP_PUSH=1` 可跳过一次。若检查或网络失败，提交保留在本机，修复后可再次提交，或核查待推历史后手动推送。
- GitHub 的 `main` 更新会触发 Vercel 生产构建。构建重新运行 Node 测试并核对发布文件清单，成功后才切换主站。GitHub Actions 独立验证 Python 和网站并更新备用站。在 [浏览器检查](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/pages-check.yml) 中选择 `vercel` 或 `pages` 可验证真实行情、日报和移动端。
- 仅 Vercel 生产环境的 `POST /api/insight` 使用 `DEEPSEEK_API_KEY` 和私有 Blob 的 `BLOB_READ_WRITE_TOKEN`。接口只接收股票代码和收盘日期，不接受自定义提示词。应用用每日变化的网络地址摘要限流，私有缓存不可用时暂停生成。原有批量解读已取消定时运行，[旧报告](https://finagent-desk.vercel.app/#archive)标明历史日期。网站不提供券商、审批、下单或本机数据库访问。
- 目前使用 Vercel Hobby，仅限个人或非商业用途。参见 [Vercel 服务条款](https://vercel.com/legal/terms)。

运行 `python -m http.server 8000 --bind 127.0.0.1 --directory site` 即可[本地预览](http://127.0.0.1:8000/)。使用 Node 24 运行 `node --test tests/*.test.mjs` 验证网站。离线测试中的行情夹具不会进入发布目录。

### 环境要求

- Python 3.11 或 3.12
- Git

### Demo 模式（5 分钟，无需外部服务）

```powershell
# 克隆仓库
git clone https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-.git FinAgent
cd FinAgent

# 配置环境变量
Copy-Item .env.example .env

# 安装依赖
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"

# 初始化 Demo 数据
.\.venv\Scripts\python -m finagent.cli bootstrap-demo

# 运行日频流水线
.\.venv\Scripts\python -m finagent.cli run-daily

# 人工审核并发布报告
.\.venv\Scripts\python -m finagent.cli publish-report --operator <你的名字>

# 执行模拟交易
.\.venv\Scripts\python -m finagent.cli paper-demo --confirm --operator <你的名字>

# 运行样本外回测
.\.venv\Scripts\python -m finagent.cli backtest

# 运行测试
.\.venv\Scripts\python -m pytest
```

也可以一键运行端到端 Demo：

```powershell
python scripts/demo_e2e.py
```

此脚本依次完成：造数 → 日报生成 → HITL 审批（Demo 模式自动确认）→ 模拟下单 → 持仓快照，全程基于本地 SQLite 运行，确定性规则兜底。

---

## 项目结构

```
FinAgent/
├── finagent/                       # 核心应用包
│   ├── __init__.py                 # 版本信息 (0.1.0)
│   ├── api.py                      # FastAPI REST 接口
│   ├── cli.py                      # 统一命令行入口
│   ├── config.py                   # Pydantic 配置管理（从 .env 加载）
│   ├── capital_gate.py             # Ed25519 资本证据账本
│   ├── controls.py                 # 熔断机制实现
│   ├── db.py                       # 数据库抽象层（SQLite / MySQL）
│   ├── readiness.py                # 运行时健康与就绪检查
│   ├── vector_store.py             # pgvector 新闻向量检索
│   │
│   ├── agents/                     # 多智能体系统
│   │   ├── fundamental_agent.py    # 基本面因子分析
│   │   ├── macro_agent.py          # 宏观环境评估
│   │   ├── technical_agent.py      # 技术信号生成
│   │   ├── sentiment_agent.py      # 新闻情绪 + 向量嵌入
│   │   ├── debate.py               # LLM 驱动的信号辩论综合
│   │   ├── report_agent.py         # Markdown 日报生成
│   │   ├── risk_agent.py           # 组合构建 + 风控约束
│   │   └── trader_coordinator.py   # 交易审批协调
│   │
│   ├── data/                       # 数据层
│   │   ├── demo.py                 # Demo 数据初始化
│   │   └── repository.py           # Repository 模式数据访问
│   │
│   ├── harness/                    # Agent 运行边界
│   │   ├── budget.py               # 预算管理器 + Kill Switch
│   │   ├── llm.py                  # LLM 客户端抽象
│   │   ├── runtime_tools.py        # Agent 工具注册表
│   │   └── trace.py               # 全链路追踪与回放
│   │
│   ├── pipelines/                  # 编排流水线
│   │   ├── daily.py                # LangGraph 日频选股流水线
│   │   └── hello.py                # 连通性测试
│   │
│   ├── protocol/                   # 数据契约
│   │   └── signal.py               # SignalObject 含证据哈希
│   │
│   ├── tools/                      # 分析工具集
│   │   ├── fundamental.py          # 成长/质量指标计算
│   │   ├── news.py                 # RRF 新闻聚合
│   │   └── risk.py                 # 风险统计量计算
│   │
│   ├── research/                   # 研究沙箱
│   │   └── backtest.py             # 截面回测引擎
│   │
│   └── execution/                  # 订单执行
│       ├── coordinator.py          # 订单生命周期管理
│       ├── fingerprint.py          # 代码部署指纹
│       └── http_adapter.py         # 签名 HTTP 券商适配器
│
├── config/                         # 配置预设
│   ├── budget.yaml                 # 预算与约束配置
│   ├── system.yaml                 # 系统级配置
│   └── capital_evidence/           # 资本证据配置模板
│
├── prompts/                        # LLM 提示词模板
│   ├── _template.md                # 通用模板
│   ├── bear_t2.md                  # 空方辩论提示词
│   ├── bull_t2.md                  # 多方辩论提示词
│   ├── fundamental_t2.md           # 基本面提示词
│   ├── hypothesis_t2.md            # 假设检验提示词
│   ├── macro_t2.md                 # 宏观提示词
│   ├── review_t2.md                # 审核提示词
│   └── sentiment_t1.md             # 情绪分析提示词
│
├── evals/                          # 提示词评估
│   └── prompt_cases.yaml           # 对抗性测试用例
│
├── scripts/                        # 运维脚本
│   ├── bootstrap_demo.py           # Demo 数据初始化
│   ├── demo_e2e.py                 # 端到端 Demo
│   ├── scheduler.py                # 定时调度器
│   ├── validate_prompt_evals.py    # 提示词合约校验
│   ├── generate_api_principal.py   # Ed25519 身份生成
│   ├── generate_capital_keypair.py # 资本签名密钥生成
│   ├── probe_broker_gateway.py     # 券商网关预检
│   ├── build_pit.py                # PIT 数据构建
│   ├── build_qfq.py                # 前复权数据构建
│   ├── calc_factors.py             # 因子计算
│   ├── clean_news.py               # 新闻清洗
│   ├── embed_news.py               # 新闻向量化
│   ├── pyfinopen_agent_schema.sql  # Agent 表 DDL
│   ├── pyfinopen_runtime_schema.sql # 运行库表 DDL
│   ├── pyfinopen_agent_schema_rollback.sql  # Agent 表回滚
│   ├── pyfinopen_runtime_schema_rollback.sql # 运行库回滚
│   ├── profile_database.py         # 数据库性能分析
│   ├── verify_qfq.py               # 前复权数据校验
│   └── refresh_qfq.py              # 前复权数据刷新
│
├── tests/                          # 测试套件（pytest）
│   ├── conftest.py                 # 测试夹具
│   ├── test_auth.py                # 认证测试
│   ├── test_backtest.py            # 回测测试
│   ├── test_broker_probe.py        # 券商探针测试
│   ├── test_capital_gate.py        # 资本闸门测试
│   ├── test_data_engineering.py    # 数据工程测试
│   ├── test_db_migrations.py       # 数据库迁移测试
│   ├── test_harness.py             # Harness 测试
│   ├── test_hello.py               # 连通性测试
│   ├── test_http_broker_adapter.py # HTTP 券商适配器测试
│   ├── test_kill_switch_clearance.py # 熔断清除测试
│   ├── test_live_execution.py      # 实盘执行测试
│   ├── test_pipeline.py            # 流水线测试
│   ├── test_pit.py                 # PIT 数据测试
│   ├── test_prompt_evals.py        # 提示词评估测试
│   ├── test_readiness.py           # 就绪检查测试
│   ├── test_report_hitl.py         # HITL 报告测试
│   ├── test_research.py            # 研究沙箱测试
│   ├── test_research_pipeline.py   # 研究流水线测试
│   ├── test_risk.py                # 风控测试
│   ├── test_signal.py              # 信号协议测试
│   ├── test_staged_pipeline.py     # 分阶段流水线测试
│   ├── test_technicals.py          # 技术指标测试
│   └── test_trader.py              # 交易协调器测试
│
├── docs/                           # 设计文档
│   ├── architecture.md             # 架构设计与 24 步落地路线图
│   ├── deployment_runbook.md       # 生产部署手册
│   ├── broker_gateway_contract.md  # 券商网关接口契约
│   ├── capital_gate_runbook.md     # 资本证据操作手册
│   ├── acceptance_matrix.md        # 验收矩阵
│   ├── profit_validation.md        # 收益验证方法论
│   ├── go_live_checklist.md        # 上线上线检查清单
│   ├── capital_gate_verification_2026-07-17.md  # 资本闸门验证报告
│   ├── live_execution_verification_2026-07-17.md # 实盘执行验证报告
│   └── verification_report_2026-07-16.md        # 验收报告
│
├── data/                           # 本地数据目录
├── reports/                        # 生成的日报
├── .github/workflows/ci.yml        # CI/CD 流水线
├── Dockerfile                      # 生产 Docker 镜像
├── docker-compose.yml              # 本地编排
├── pyproject.toml                  # 项目元数据与工具配置
├── .env.example                    # 环境变量模板
├── .gitignore
├── README.md                       # 英文文档
└── README_CN.md                    # 中文文档（本文件）
```

---

## 核心模块

### 多智能体流水线

日频选股流水线通过 **LangGraph**（`finagent/pipelines/daily.py`）编排为有向工作流：

1. **数据质量控制** — 校验 PIT 数据新鲜度，检测行情过期，验证特征完整性。
2. **量化筛选漏斗（T0）** — 基于成长指标、流动性阈值、行业上限的规则过滤。
3. **多智能体分析** — 四类专业 Agent 分析各候选标的：
   - `MacroAgent` — 货币政策、板块轮动、市场风格
   - `FundamentalAgent` — DCF、ROE、盈利质量、F-Score
   - `TechnicalAgent` — 动量、成交量、形态识别
   - `SentimentAgent` — 基于 `BAAI/bge-large-zh-v1.5` 的新闻嵌入，RRF 排序聚合
4. **辩论综合** — 温度分层的 LLM 辩论工作流，综合冲突信号产出统一排序。
5. **组合构建** — RiskAgent 严格执行持仓限制（单票 ≤5%、单行业 ≤20%）、现金权重和流动性约束。
6. **日报生成** — 结构化 Markdown 报告，附带证据链和持仓逻辑。

所有 Agent 运行在 **Harness（约束边界）** 内：工具注册表保障版本一致性，预算管理器跟踪 Token 消耗，Kill Switch 可在任何阶段中断执行。

### 量化筛选漏斗

在任何 Agent 被调用之前，候选标的必须通过确定性漏斗：

- **流动性筛选**：20 日均成交额 ≥ ¥5,000 万
- **成长筛选**：营收和利润增速超可配置阈值
- **质量筛选**：ROE、负债率、经营现金流覆盖
- **行业上限**：单一行业不超过组合的 20%
- **Top-N 筛选**：按综合得分排序，上限 20 只；不足则保留现金，不放宽上限

所有阈值可在 `.env` 和 `config/budget.yaml` 中配置。

### 独立风控

风控 Agent（`finagent/agents/risk_agent.py`）作为独立组件运行，实行以下约束：

| 约束项 | 默认值 | 配置项 |
|--------|-------|--------|
| 单票最大权重 | 5% | `FINAGENT_MAX_SYMBOL_WEIGHT` |
| 单行业最大权重 | 20% | `FINAGENT_MAX_INDUSTRY_WEIGHT` |
| 最低 20 日成交额 | ¥5,000 万 | `FINAGENT_MIN_20D_AMOUNT` |
| 交易成本 | 15 bps | `FINAGENT_TRANSACTION_COST_BPS` |
| 滑点 | 10 bps | `FINAGENT_SLIPPAGE_BPS` |
| 模拟资金 | ¥1,000 万 | `FINAGENT_PAPER_CAPITAL` |
| 实盘最大日亏损 | 3% | `FINAGENT_MAX_LIVE_DAILY_LOSS` |
| 实盘最大敞口 | 100% | `FINAGENT_MAX_LIVE_GROSS_EXPOSURE` |
| 实盘最大日换手 | 120% | `FINAGENT_MAX_LIVE_DAILY_TURNOVER` |

风险统计量（VaR、CVaR、Beta、相关性矩阵）通过 `finagent/tools/risk.py` 计算，在任何报告或订单生成前对组合进行校验。

### 资本闸门

资本闸门（`finagent/capital_gate.py`）是系统最核心的安全机制。它阻止真实资金部署，直到五项前置条件获得密码学证明：

| 闸门 | 描述 | 证据要求 |
|------|------|---------|
| **真实样本外** | 样本外 Sharpe ≥ 0.80，最大回撤 ≤ 20% | ≥120 个交易日 OOS 回测 |
| **模拟盘** | 稳定模拟执行 | ≥60 个连续交易日 |
| **对账** | 零现金差异 | 券商结单 vs. 内部账本 |
| **三方签字** | 投资、风控、数据三方审批 | Ed25519 签名，同一证据范围 |
| **券商适配器审计** | 券商网关沙箱验收 | 双人对全部 15 项券商场景审计 |

闸门使用 **Ed25519 非对称密码学** 进行证据签名。`FINAGENT_ALLOW_LIVE_TRADING` 默认为 `false`，资本闸门**不可通过配置开关绕过**——它从 Ed25519 角色签名证据账本动态计算。

### 熔断机制

基于文件系统的熔断机制（`finagent/controls.py`）可暂停全部交易活动：

- **触发**：在 `FINAGENT_KILL_SWITCH` 路径创建哈希文件
- **解除**：需投资 + 风控双人 Ed25519 签名审批
- **效果**：所有交易执行工具拒绝操作；日报流水线继续以仅分析模式运行

解除记录保存于资本证据账本，形成完整审计链。

### 执行内核

执行内核（`finagent/execution/`）提供券商无关的订单管理层：

- **订单生命周期**：提交 → 确认 → 部分成交 → 完全成交 → 对账
- **幂等性**：相同 `client_order_id` 的重复提交被拒绝
- **审计链**：每次订单状态变更均记录时间戳和操作人身份
- **故障恢复**：`live-recover` 从最近已知正常状态回放订单账本
- **券商适配器**：签名 HTTP 适配器，支持 HMAC 认证、Webhook 校验、超时管理

---

## CLI 命令参考

所有命令通过统一的 `finagent` CLI 访问：

### Demo 与开发

```bash
# 初始化 Demo 数据
python -m finagent.cli bootstrap-demo [--stocks 80]

# 运行日频选股流水线
python -m finagent.cli run-daily [--date 2026-07-14]

# 回放指定 trace
python -m finagent.cli replay <trace_id>

# 运行样本外回测
python -m finagent.cli backtest [--top-n 20]

# 执行模拟交易（需已发布报告）
python -m finagent.cli paper-demo --confirm --operator <姓名>
```

### 日报审核（HITL 人工介入）

```bash
# 发布日报（人工审批）
python -m finagent.cli publish-report --operator <姓名>

# 驳回报告
python -m finagent.cli reject-report --operator <姓名>

# 自动过期超时未审报告
python -m finagent.cli expire-reports [--timeout-minutes 30]
```

### 就绪检查与资本状态

```bash
# 系统就绪检查
python -m finagent.cli readiness

# 资本闸门状态
python -m finagent.cli capital-status

# 记录资本证据
python -m finagent.cli capital-record --gate <real_oos|broker_audit> \
    --date <日期> --file <证据.json> --attester <姓名>

# 模拟盘对账
python -m finagent.cli capital-reconcile --date <日期> \
    --file <对账单.json> --attester <姓名>

# 多方资本签字
python -m finagent.cli capital-signoff --role <investment|risk|data> \
    --operator <姓名> --comment "<理由>"
```

### 实盘交易（仅生产模式）

```bash
# 生成部署指纹
python -m finagent.execution.fingerprint

# 券商网关预检探针
python scripts/probe_broker_gateway.py --account <ID> --symbol 600519 \
    --expected-host <网关地址> --samples 3 --output secure/probe.json

# 实盘订单管理
python -m finagent.cli live-approve --decision <决策ID> --operator <姓名>
python -m finagent.cli live-submit --decision <决策ID> --account <账户> \
    --limit-price <限价> --operator <姓名> --confirm-live
python -m finagent.cli live-cancel --client-order-id <订单ID> \
    --operator <姓名> --confirm-live
python -m finagent.cli live-recover --confirm-live
python -m finagent.cli live-status
```

### 熔断管理

```bash
# 熔断解除签字
python -m finagent.cli kill-clear-signoff --role <investment|risk> \
    --clearance-id <ID> --operator <姓名> --comment "<理由>"

# 执行熔断解除
python -m finagent.cli kill-clear --clearance-id <ID> --confirm-clear
```

### 服务与调度

```bash
# 启动 API 服务
python -m finagent.cli serve [--host 127.0.0.1] [--port 8000]

# 定时日频流水线
python scripts/scheduler.py [--run-once] [--date 2026-07-14]
```

---

## API 接口

FastAPI 应用（`finagent/api.py`）提供以下端点：

| 方法 | 端点 | 说明 | 鉴权 |
|------|------|------|------|
| `GET` | `/health` | 存活检查 | 无 |
| `GET` | `/ready` | 就绪检查（数据库 + 服务） | 无 |
| `GET` | `/reports/latest` | 最新日报 | API Key |
| `GET` | `/reports/{date}` | 指定日期报告 | API Key |
| `POST` | `/reports/{date}/publish` | 发布报告（HITL） | API Key + 角色 |
| `GET` | `/trace/{trace_id}` | 全链路追踪回放 | API Key |
| `POST` | `/kill-switch/clear` | 熔断解除 | API Key + 双角色 |

所有写入端点需要 HMAC 签名请求，通过 Ed25519 身份密钥环进行角色访问控制。

### 健康检查示例

```bash
curl http://127.0.0.1:8000/health
# {"status":"ok","version":"0.1.0"}

curl http://127.0.0.1:8000/ready
# {"operational_ready":true,"capital_ready":false,"checks":{...}}
```

---

## 生产部署

### 前置条件

1. **数据源**：pyfinopen MySQL 5.7 数据库，含 PIT 前复权历史数据
2. **LLM API**：DeepSeek API Key（兼容 OpenAI 接口格式）
3. **向量库**（可选）：pgvector 用于新闻嵌入语义搜索
4. **券商网关**：签名 HTTP 券商适配器用于实盘交易

### 部署步骤

```bash
# 1. 克隆仓库
git clone https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-.git FinAgent
cd FinAgent

# 2. 配置环境变量
cp .env.example .env
# 编辑 .env，填入生产值：
#   - FINAGENT_MODE=live
#   - PYFINOPEN_* 数据库凭证
#   - DEEPSEEK_API_KEY
#   - FINAGENT_ALLOW_LIVE_TRADING=false  # 初始必须保持 false

# 3. 生成 API 身份令牌
python scripts/generate_api_principal.py --name <姓名> --role <角色> \
    --token-out secure/token.txt --fragment-out secure/principal.json

# 4. 初始化数据库 Schema
# 先在备份库执行，核验后再执行生产库：
mysql -h <主机> -u <用户> -p < scripts/pyfinopen_agent_schema.sql
mysql -h <主机> -u <用户> -p < scripts/pyfinopen_runtime_schema.sql

# 5. 运行就绪检查
python -m finagent.cli readiness
# 确认：operational_ready = true

# 6. Docker 部署
docker compose up --build -d

# 7. 验证
curl http://127.0.0.1:8000/ready
```

### 安全要求

- API 仅绑定 `127.0.0.1`；公网访问需置于 TLS 反向代理之后
- 容器以非 root 用户运行（`finagent`，UID 10001）
- 文件系统为只读（Docker `read_only: true`）
- 所有密钥通过环境变量注入，不在文件或代码中存储
- 外部数据库连接使用最小权限账号
- 熔断文件须放在运维团队可访问的持久化卷上

### 券商网关接入

在任何实盘订单提交之前：

1. 生成部署指纹：`python -m finagent.execution.fingerprint`
2. 将 `FINAGENT_BROKER_ADAPTER_CODE_HASH` 设为指纹输出
3. 运行只读预检探针（仅查询账户和行情，不下单）：
   ```bash
   python scripts/probe_broker_gateway.py --account <ID> --symbol 600519 \
       --expected-host <网关主机> --samples 3 --output secure/probe.json
   ```
4. 完成全部 15 项券商场景的双人沙箱审计
5. 全部资本闸门通过后，设置 `FINAGENT_ALLOW_LIVE_TRADING=true`

---

## 开发指南

### 环境搭建

```bash
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
```

### 质量门禁

```bash
# 格式检查
python -m ruff format --check finagent scripts tests

# 代码检查
python -m ruff check finagent scripts tests

# 类型检查
python -m compileall -q finagent scripts

# 提示词合约校验
python scripts/validate_prompt_evals.py

# 全量测试
python -m pytest -v

# 覆盖率
python -m pytest --cov=finagent --cov-report=html
```

### 技术栈

| 层级 | 技术 |
|------|------|
| **运行时** | Python 3.11–3.12 |
| **流水线编排** | LangGraph 0.6+ |
| **API 框架** | FastAPI 0.115+ |
| **数据处理** | Pandas 2.2+、NumPy 2.0+ |
| **数据库** | SQLAlchemy 2.0+（Demo: SQLite；生产: MySQL 5.7） |
| **向量检索** | pgvector + BAAI/bge-large-zh-v1.5 嵌入 |
| **大语言模型** | DeepSeek Chat（Tier-1）+ DeepSeek Reasoner（Tier-2） |
| **密码学** | Ed25519（cryptography 49+） |
| **定时任务** | APScheduler 3.10+ |
| **容器化** | Docker + docker-compose |
| **CI/CD** | GitHub Actions |
| **代码检查** | Ruff 0.9+ |

### 运行测试

```bash
# 全量
python -m pytest -q

# 按模块
python -m pytest tests/test_agents.py -v
python -m pytest tests/test_capital_gate.py -v
python -m pytest tests/test_backtest.py -v

# 覆盖率
python -m pytest --cov=finagent --cov-report=term
```

---

## 文档索引

| 文档 | 说明 |
|------|------|
| [`docs/architecture.md`](docs/architecture.md) | 系统架构与 24 步落地路线图 |
| [`docs/deployment_runbook.md`](docs/deployment_runbook.md) | 生产环境部署流程 |
| [`docs/broker_gateway_contract.md`](docs/broker_gateway_contract.md) | 券商网关接口规范 |
| [`docs/capital_gate_runbook.md`](docs/capital_gate_runbook.md) | 资本闸门证据与签字流程 |
| [`docs/acceptance_matrix.md`](docs/acceptance_matrix.md) | 逐项验收标准 |
| [`docs/profit_validation.md`](docs/profit_validation.md) | 收益验证方法论 |
| [`docs/go_live_checklist.md`](docs/go_live_checklist.md) | 生产上线检查清单 |

---

## 许可与免责声明

**专有许可**。保留所有权利。

**⚠️ 免责声明**：FinAgent 是一个量化研究和假设验证平台。它不提供投资建议，不做投资推荐，也不保证任何交易结果。系统设计用于产出可审计、可追溯的信号——而非承诺盈利。任何涉及真实资金的部署需要：（1）样本外验证、（2）完整交易成本核算、（3）≥60 个模拟盘交易日、（4）数据新鲜度验证、（5）资本闸门强制执行的多方人工审批。

过往表现（包括回测结果）不预示未来收益。所有交易均存在亏损风险。本项目不能、也不会保证盈利。

---

<div align="center">

**基于 LangGraph · FastAPI · DeepSeek · Ed25519 构建**

</div>
