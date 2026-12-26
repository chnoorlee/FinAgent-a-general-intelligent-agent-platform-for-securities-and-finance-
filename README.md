<div align="center">

<h1>FinAgent</h1>

Shanghai, Shenzhen and Beijing A-share markets and multi-agent research

<h2><a href="https://finagent-desk.vercel.app/">Open FinAgent · 打开投研工作台 ↗</a></h2>

[finagent-desk.vercel.app](https://finagent-desk.vercel.app/)

[A-share quotes](https://finagent-desk.vercel.app/#market) · [AI scores](https://finagent-desk.vercel.app/#desk) · [Screener](https://finagent-desk.vercel.app/#screen) · [Portfolio risk](https://finagent-desk.vercel.app/#risk) · [Backtest](https://finagent-desk.vercel.app/#test) · [Daily report](https://finagent-desk.vercel.app/#report) · [DeepSeek notes](https://finagent-desk.vercel.app/#map) · [GitHub Pages mirror](https://chnoorlee.github.io/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/)

<a href="https://finagent-desk.vercel.app/"><img src="docs/finagent-preview.jpg" width="100%" alt="FinAgent dashboard preview with A-share quotes and DeepSeek research at the 25 December 2026 close. Open the live site."></a>

[![CI](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/ci.yml/badge.svg)](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/ci.yml)
[![Python](https://img.shields.io/badge/python-3.11%20%7C%203.12-blue)](https://www.python.org/)
[![License](https://img.shields.io/badge/license-Proprietary-red)](#license--disclaimer)

[English](README.md) | [简体中文](README_CN.md)

</div>

---

## Table of Contents

- [Overview](#overview)
- [Architecture](#architecture)
- [Quick Start](#quick-start)
- [Project Structure](#project-structure)
- [Core Components](#core-components)
  - [Multi-Agent Pipeline](#multi-agent-pipeline)
  - [Quantitative Screening](#quantitative-screening)
  - [Risk Control](#risk-control)
  - [Capital Gate](#capital-gate)
  - [Kill Switch](#kill-switch)
  - [Execution Kernel](#execution-kernel)
- [CLI Reference](#cli-reference)
- [API Reference](#api-reference)
- [Production Deployment](#production-deployment)
- [Development](#development)
- [Documentation](#documentation)
- [License & Disclaimer](#license--disclaimer)

---

## Overview

FinAgent is an **auditable, institutional-grade multi-agent stock selection system** for the Chinese A-share market. It decomposes daily frequency selection into rule-based quantitative computation, constrained LLM judgment, independent risk control, out-of-sample backtesting, and simulated execution — producing explainable, traceable investment hypotheses.

The system is designed with two isolated feedback loops:

- **Production Loop**: consumes only registered signals; operates under capital gate constraints, independent risk control, and multi-party human signoff.
- **Research Loop**: proposes and validates new signals within a read-only sandbox; signals must pass out-of-sample evaluation before registration.

**⚠️ Important Disclaimer**: This project is an engineering system for generating and validating excess-return hypotheses. It cannot and does not guarantee profitability. Before any real capital is deployed, five mandatory gates must be cleared: out-of-sample validation, realistic transaction cost accounting, ≥60 sessions of paper trading, data freshness checks, and multi-party human approval.

---

## Architecture

```
pyfinopen → PIT/Adjusted/Features → T0 Funnel → Constrained Agents → Long/Short Decision
     │                                                            │
     ├── Research Sandbox → OOS Evaluation → Signal Registry ────┘
                                                                  │
                                              Independent Risk → Report → Paper Trading
                                                                  │
                                 Capital Evidence + Dual Signoff + Kill Switch
                                                                  │
                                                Signed Broker Gateway
```

### Design Principles

| Principle | Implementation |
|-----------|---------------|
| **Separation of Concerns** | Rule engines compute; LLMs judge; Risk control gates; Humans approve |
| **Traceability** | Every decision linked to `trace_id` with full replay capability |
| **Capital Gate** | Ed25519 multi-party cryptographic evidence ledger — cannot be bypassed by configuration |
| **Defense in Depth** | Kill Switch, position limits, exposure caps, stale data rejection, per-order audit chain |
| **Idempotency** | Order submission, paper reconciliation, and daily runs are idempotent |

### Multi-Agent Decision Flow

```text
Macro Agent  →  Fundamental Agent  →  Technical Agent  →  Sentiment Agent
        └──────────────── Debate Agent (LLM) ────────────────┘
                              │
                     Risk Agent (Portfolio Construction)
                              │
                     Report Generation → HITL Review → Paper/Live Execution
```

Each agent produces structured `SignalObject` payloads with evidence hashes. The Debate Agent synthesizes conflicting signals using a temperature-controlled LLM workflow (Tier-1: `deepseek-chat`; Tier-2: `deepseek-reasoner`).

---

## Quick Start

### Online research dashboard

[Browse Shanghai, Shenzhen and Beijing A shares](https://finagent-desk.vercel.app/). Search by ticker, Chinese name or pinyin initials. Filter by exchange, board and price direction. Open a stock for its quote and daily chart. Watchlists stay in the browser. CSV exports cover all filtered pages.

- CNINFO supplies candidate codes. On failure, the last verified directory can be used for up to seven calendar days. Its date is shown and new listings may be missing. Prices are always checked for the displayed session. Tencent Finance supplies batched quotes and Sina Finance fills gaps after validation. Rows show the provider and Beijing time. Zero-turnover observations and missing quotes are separate and excluded from breadth. Candidates may include pending listings.
- Visible market pages check for updates every three minutes from 09:30 to 16:30 Beijing time on weekdays. Vercel caches quotes for 120 seconds. Batched quotes may lag. Daily charts prefer the Vercel cache and fall back to direct requests to Tencent Finance and Eastmoney. A backup uses adjusted Sina bars verified against the published close. Charts can also show explicitly labeled unadjusted Sina bars checked against a Tencent quote.

#### Scores, screening and backtests

- [Scores](https://finagent-desk.vercel.app/#desk) and the [screener](https://finagent-desk.vercel.app/#screen) cover all Shanghai, Shenzhen and Beijing A shares with dated closing records. A score requires 61 consecutive trading sessions with verified adjusted bars and positive volume. Use the unscored filter to inspect exclusions. Intraday quotes and closing scores can have different dates. Adjusted prices come from Tencent Finance, Eastmoney or Sina daily bars with dated adjustment factors checked against the close.
- A [ridge regression](scripts/alpha.mjs) learns five-session return ranks from 20- and 60-session momentum, 20-session volatility, 60-session maximum drawdown and relative volume. A score of 90 places the model signal around the 90th percentile of eligible stocks that day. It gives no probability of a price increase.
- The [backtest](https://finagent-desk.vercel.app/#test) ranks eligible stocks after each week's first close using only outcomes known by then. It targets 20 equal positions at the following close and charges 25 basis points on each side. Missing trades block execution and freeze the last valuation. The final 30% of holding days show walk-forward results against the CSI 300 price index. [Portfolio risk](https://finagent-desk.vercel.app/#risk) shows the latest targets. Actual backtest weights can differ.
- The current directory omits historical delistings. Survivorship bias, revisions to adjusted prices and missing marks can distort results. The model omits limit queues, lot sizes and market impact. The public dashboard supports research only. The Python examples below run separately.

#### Cloud updates and retention

- The [closing job](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/quotes.yml) is scheduled for 16:23 Beijing time on weekdays, with a 17:07 retry for missing closes. New studies also trigger a refresh of the GitHub Pages backup. After a successful run, the [research job](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/research.yml) checks for a new close and processes up to 520 sessions in runner memory. Only compact results are published. No local market-history database is needed. A second check runs at 17:35 and skips dates already covered.
- [Rolling storage](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/releases/tag/finagent-rolling) keeps at most two files each for quotes and research. A validated update replaces the older slot while the latest good copy stays available. Failed checks leave the previous date visible. This rotation excludes the bundled fallback, Git history and the separate DeepSeek archive.
- [DeepSeek Flash](https://finagent-desk.vercel.app/#map) runs on demand when a reader selects a Shanghai, Shenzhen or Beijing A-share. Browsing, typing and refreshing do not trigger model calls. These notes do not affect scores, screening or backtests. AI can make mistakes.
- Eastmoney and Sina Finance provide news, announcements and estimated capital flows. Eastmoney supplies cumulative reported revenue and parent net income with year-on-year comparisons. The page links to the sources and shows Beijing timestamps or original dates, marking post-close items separately. The model receives up to three recent headlines each for news (90 days) and announcements (180 days), along with dates, financial figures, same-session flow estimates and available market indicators. Public headlines may identify issuers. Full articles and filings are excluded.
- Missing data is marked explicitly. Without quotes, only verified public disclosures or reporting can be discussed. When all four sources are missing the model is skipped. Each instance caches up to 64 sets of source data for five minutes. The browser keeps at most 12 notes in memory.
- The private cache stores notes and input digests, excluding the raw source lists. Requests can reuse a note for the same stock, close and evidence. A new session replaces the previous one on first use. The cache holds up to 256 entries in FIFO order and expires after ten days without writes. The service allows up to 240 new attempts per Beijing day, with six per rolling minute and sixty per day per IP. Failures count, cache hits do not, and model calls are never retried automatically. Charges depend on actual usage.

- Keep the model credential in the `finagent-model` environment restricted to the locked `finagent-inference` branch. Review and separately synchronize changes to inference code. The workflow writes data to `finagent-reports`. The main workflow validates the report and publishes allowlisted files only.
- Commercial operation and data redistribution require separate licensing, compliance and hosting review. See [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) and [SSE trading rules](https://www.sse.com.cn/lawandrules/sselawsrules2025/trade/universal/c/c_20260424_10816492.shtml).

#### Publishing updates

- [Vercel](https://finagent-desk.vercel.app/) serves [quotes](https://finagent-desk.vercel.app/api/market), [scores and backtests](https://finagent-desk.vercel.app/api/study) and [on-demand notes](https://finagent-desk.vercel.app/#map). The Pages mirror uses the same endpoint and shared note cache.
- The primary local checkout uses `git config --local core.hooksPath .githooks`. Other clones can opt in with the same command after reviewing their existing hooks. After a normal `main` commit the hook checks the remote, runs the web tests and verifies the public file list before pushing the commit. It never stages files. Use `FINAGENT_SKIP_PUSH=1` to skip one push. A failed check or push leaves the commit local. Correct the issue and commit again or review the outgoing history before pushing manually.
- Updates to GitHub `main` trigger Vercel production builds with Node tests and a public file allowlist. GitHub Actions separately checks Python and the website before updating the mirror. Choose `vercel` or `pages` in the [browser check](https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-/actions/workflows/pages-check.yml) to test the deployed site with live providers and a mobile viewport.
- Only the Vercel production endpoint `POST /api/insight` uses `DEEPSEEK_API_KEY` and the private Blob store's `BLOB_READ_WRITE_TOKEN`. The endpoint accepts a symbol and a closing date, never a prompt. Rate limits use daily IP pseudonyms. Generation pauses if the private store is unavailable. Scheduled batch generation is disabled. The [legacy archive](https://finagent-desk.vercel.app/#archive) retains its original dates. Web deployments exclude broker access, approvals, live orders and local databases.
- The current Hobby plan is restricted to personal or non-commercial use under the [Vercel terms](https://vercel.com/legal/terms).

Run `python -m http.server 8000 --bind 127.0.0.1 --directory site` and open the [local preview](http://127.0.0.1:8000/). Run `node --test tests/*.test.mjs` using Node 24. Offline test fixtures are excluded from the site.

### Prerequisites

- Python 3.11 or 3.12
- Git

### Demo Mode (5 minutes, no external services)

```powershell
# Clone and enter
git clone https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-.git FinAgent
cd FinAgent

# Configure
Copy-Item .env.example .env

# Install
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"

# Bootstrap demo data
.\.venv\Scripts\python -m finagent.cli bootstrap-demo

# Run daily pipeline
.\.venv\Scripts\python -m finagent.cli run-daily

# Review and publish the daily report (Human-in-the-Loop)
.\.venv\Scripts\python -m finagent.cli publish-report --operator <your-name>

# Execute paper trading
.\.venv\Scripts\python -m finagent.cli paper-demo --confirm --operator <your-name>

# Run out-of-sample backtest
.\.venv\Scripts\python -m finagent.cli backtest

# Run tests
.\.venv\Scripts\python -m pytest
```

You can also run the end-to-end demo in a single command:

```powershell
python scripts/demo_e2e.py
```

This performs data seeding, daily report generation, HITL approval (auto-confirmed in demo), paper trading, and portfolio snapshot — all against local SQLite with deterministic rule fallbacks.

---

## Project Structure

```
FinAgent/
├── finagent/                       # Core application package
│   ├── __init__.py                 # Version (0.1.0)
│   ├── api.py                      # FastAPI REST API
│   ├── cli.py                      # Unified CLI entry point
│   ├── config.py                   # Pydantic Settings (from .env)
│   ├── capital_gate.py             # Ed25519 capital evidence ledger
│   ├── controls.py                 # Kill Switch implementation
│   ├── db.py                       # Database abstraction (SQLite / MySQL)
│   ├── readiness.py                # Runtime health & readiness checks
│   ├── vector_store.py             # pgvector-based news embedding
│   │
│   ├── agents/                     # Multi-agent system
│   │   ├── fundamental_agent.py    # Fundamental factor analysis
│   │   ├── macro_agent.py          # Macro environment assessment
│   │   ├── technical_agent.py      # Technical signal generation
│   │   ├── sentiment_agent.py      # News sentiment + embedding
│   │   ├── debate.py               # LLM-driven signal synthesis
│   │   ├── report_agent.py         # Markdown report generation
│   │   ├── risk_agent.py           # Portfolio construction + risk limits
│   │   └── trader_coordinator.py   # Trade approval & coordination
│   │
│   ├── data/                       # Data layer
│   │   ├── demo.py                 # Demo data seeder
│   │   └── repository.py           # Repository pattern for DB access
│   │
│   ├── harness/                    # Agent runtime harness
│   │   ├── budget.py               # BudgetManager + KillSwitch
│   │   ├── llm.py                  # LLM client abstraction
│   │   ├── runtime_tools.py        # Tool registry for agents
│   │   └── trace.py                # Trace logger with replay
│   │
│   ├── pipelines/                  # Orchestrated pipelines
│   │   ├── daily.py                # LangGraph daily selection pipeline
│   │   └── hello.py                # Health check / connectivity test
│   │
│   ├── protocol/                   # Data contracts
│   │   └── signal.py               # SignalObject with evidence hashing
│   │
│   ├── tools/                      # Analytical tooling
│   │   ├── fundamental.py          # Growth/quality metric computation
│   │   ├── news.py                 # RRF-based news aggregation
│   │   └── risk.py                 # Risk statistics computation
│   │
│   ├── research/                   # Research sandbox
│   │   └── backtest.py             # Cross-sectional backtester
│   │
│   └── execution/                  # Order execution
│       ├── coordinator.py          # Order lifecycle management
│       ├── fingerprint.py          # Deployment code fingerprinting
│       └── http_adapter.py         # Signed HTTP broker adapter
│
├── config/                         # Configuration presets
│   ├── fundamental.yaml            # Fundamental factor weights
│   └── debate.yaml                 # Debate agent configuration
│
├── prompts/                        # LLM prompt templates
│   ├── system.md                   # System prompt
│   ├── macro.md                    # Macro agent prompt
│   ├── fundamental.md              # Fundamental agent prompt
│   ├── technical.md                # Technical agent prompt
│   ├── sentiment.md                # Sentiment agent prompt
│   ├── debate.md                   # Debate synthesis prompt
│   └── report.md                   # Report generation prompt
│
├── evals/                          # Prompt evaluation tests
│   └── prompt_evals.json           # Adversarial prompt test cases
│
├── scripts/                        # Operational scripts
│   ├── demo_e2e.py                 # End-to-end demo runner
│   ├── scheduler.py                # Scheduled daily pipeline
│   ├── validate_prompt_evals.py    # Prompt contract validation
│   ├── generate_api_principal.py   # Ed25519 principal generation
│   ├── probe_broker_gateway.py     # Broker gateway pre-flight probe
│   ├── pyfinopen_agent_schema.sql  # Agent tables DDL
│   └── pyfinopen_runtime_schema.sql # Runtime tables DDL
│
├── tests/                          # Test suite (pytest)
│   ├── test_cli.py
│   ├── test_agents.py
│   ├── test_backtest.py
│   ├── test_capital_gate.py
│   ├── test_harness.py
│   ├── test_imports.py
│   └── ...
│
├── docs/                           # Documentation
│   ├── architecture.md             # Architecture & 24-step roadmap
│   ├── deployment_runbook.md       # Production deployment guide
│   ├── broker_gateway_contract.md  # Broker gateway API contract
│   ├── capital_gate_runbook.md     # Capital evidence procedures
│   ├── acceptance_matrix.md        # Acceptance criteria
│   ├── profit_validation.md        # Profit validation methodology
│   └── go_live_checklist.md        # Production go-live checklist
│
├── data/                           # Local data directory (SQLite, reports)
├── reports/                        # Generated daily reports
├── .github/workflows/ci.yml        # CI/CD pipeline
├── Dockerfile                      # Production Docker image
├── docker-compose.yml              # Local orchestration
├── pyproject.toml                  # Project metadata & tooling config
├── .env.example                    # Environment variable template
├── .gitignore
└── README.md
```

---

## Core Components

### Multi-Agent Pipeline

The daily selection pipeline is orchestrated via **LangGraph** (`finagent/pipelines/daily.py`) as a directed workflow:

1. **Data Quality Control** — Validate PIT data freshness, check for stale quotes, verify feature completeness.
2. **Quantitative Screening (T0 Funnel)** — Rule-based filtering using growth metrics, liquidity thresholds, and industry caps.
3. **Multi-Agent Analysis** — Four specialized agents analyze each candidate:
   - `MacroAgent` — Monetary policy, sector rotation, market regime
   - `FundamentalAgent` — DCF, ROE, earnings quality, F-Score
   - `TechnicalAgent` — Momentum, volume, pattern recognition
   - `SentimentAgent` — News embedding via `BAAI/bge-large-zh-v1.5`, RRF aggregation
4. **Debate Synthesis** — Tiered LLM workflow resolves conflicting agent signals into a unified ranking.
5. **Portfolio Construction** — RiskAgent enforces position limits (max 5% per symbol, 20% per industry), cash weighting, and liquidity constraints.
6. **Report Generation** — Structured Markdown report with evidence trails and position rationale.

All agents operate within a **Harness** that constrains their capabilities: tools are registered and versioned, budgets track token consumption, and the Kill Switch can halt execution at any stage.

### Quantitative Screening

Before any agent is invoked, candidates pass through a deterministic funnel:

- **Liquidity Filter**: 20-day average turnover ≥ ¥50M
- **Growth Filter**: Revenue and earnings growth above configurable thresholds
- **Quality Filter**: ROE, debt ratio, cash flow coverage
- **Industry Cap**: No industry exceeds 20% of portfolio
- **Top-N Selection**: Up to 20 candidates sorted by composite score; cash held for shortfalls

All thresholds are configurable in `.env` and `config/fundamental.yaml`.

### Risk Control

The Risk Agent (`finagent/agents/risk_agent.py`) operates as an independent component with the following constraints:

| Constraint | Default | Config Key |
|-----------|---------|------------|
| Max position weight | 5% | `FINAGENT_MAX_SYMBOL_WEIGHT` |
| Max industry weight | 20% | `FINAGENT_MAX_INDUSTRY_WEIGHT` |
| Min 20-day turnover | ¥50M | `FINAGENT_MIN_20D_AMOUNT` |
| Transaction cost | 15 bps | `FINAGENT_TRANSACTION_COST_BPS` |
| Slippage | 10 bps | `FINAGENT_SLIPPAGE_BPS` |
| Paper capital | ¥10M | `FINAGENT_PAPER_CAPITAL` |

Risk statistics (VaR, CVaR, beta, correlation matrix) are computed using `finagent/tools/risk.py` and validated against the portfolio before any report or order is generated.

### Capital Gate

The Capital Gate (`finagent/capital_gate.py`) is the system's core safety mechanism. It prevents real capital from being deployed until five mandatory prerequisites are cryptographically proven:

| Gate | Description | Evidence Required |
|------|-------------|-------------------|
| **Real OOS** | Out-of-sample Sharpe ≥ 0.80, drawdown ≤ 20% | ≥120 trading days of OOS backtest |
| **Paper Trading** | Stable simulated execution | ≥60 consecutive sessions |
| **Reconciliation** | Zero cash discrepancies | Broker statement vs. internal ledger |
| **Three-Party Signoff** | Investment, Risk, Data approval | Ed25519 signatures on same evidence scope |
| **Broker Adapter Audit** | Broker gateway sandbox clearance | Dual-human audit of all 15 broker scenarios |

The gate uses **Ed25519 asymmetric cryptography** for evidence signing. `FINAGENT_ALLOW_LIVE_TRADING` defaults to `false` and the capital gate cannot be bypassed through configuration — it dynamically evaluates the cryptographic evidence ledger.

### Kill Switch

A file-system-based Kill Switch (`finagent/controls.py`) can halt all trading activity:

- **Activation**: Create a hash file at `FINAGENT_KILL_SWITCH` path
- **Clearance**: Requires dual signoff (Investment + Risk roles) with Ed25519-signed clearance evidence
- **Effect**: All trade execution tools refuse to operate; daily pipeline continues in analysis-only mode

Clearance records are stored in the capital evidence ledger for audit trail.

### Execution Kernel

The execution kernel (`finagent/execution/`) provides a broker-agnostic order management layer:

- **Order Lifecycle**: Submit → Acknowledge → Partial Fill → Complete Fill → Reconcile
- **Idempotency**: Duplicate submissions with the same `client_order_id` are rejected
- **Audit Chain**: Every order state transition is recorded with timestamps and operator identity
- **Recovery**: `live-recover` replays the order ledger from the last known good state
- **Broker Adapter**: Signed HTTP adapter with HMAC authentication, webhook verification, and timeout management

---

## CLI Reference

All commands are accessible through the unified `finagent` CLI:

### Demo & Development

```bash
# Bootstrap demo data
python -m finagent.cli bootstrap-demo [--stocks 80]

# Run daily selection pipeline
python -m finagent.cli run-daily [--date 2026-07-14]

# Replay a specific trace
python -m finagent.cli replay <trace_id>

# Run out-of-sample backtest
python -m finagent.cli backtest [--top-n 20]

# Execute paper trading (requires published report)
python -m finagent.cli paper-demo --confirm --operator <name>
```

### Report Review (HITL)

```bash
# Publish a daily report (Human-in-the-Loop approval)
python -m finagent.cli publish-report --operator <name>

# Reject a report
python -m finagent.cli reject-report --operator <name>

# Auto-expire stale pending reports
python -m finagent.cli expire-reports [--timeout-minutes 30]
```

### Readiness & Capital Status

```bash
# System readiness check
python -m finagent.cli readiness

# Capital gate status
python -m finagent.cli capital-status

# Record capital evidence
python -m finagent.cli capital-record --gate <real_oos|broker_audit> --date <date> \
    --file <evidence.json> --attester <name>

# Reconcile paper trading session
python -m finagent.cli capital-reconcile --date <date> --file <statement.json> \
    --attester <name>

# Multi-party capital signoff
python -m finagent.cli capital-signoff --role <investment|risk|data> \
    --operator <name> --comment "<reason>"
```

### Live Trading (Production Only)

```bash
# Generate execution fingerprint
python -m finagent.execution.fingerprint

# Broker gateway pre-flight probe
python scripts/probe_broker_gateway.py --account <id> --symbol 600519 \
    --expected-host <gateway> --samples 3 --output <secure/probe.json>

# Live order management
python -m finagent.cli live-approve --decision <id> --operator <name>
python -m finagent.cli live-submit --decision <id> --account <id> \
    --limit-price <price> --operator <name> --confirm-live
python -m finagent.cli live-cancel --client-order-id <id> --operator <name> \
    --confirm-live
python -m finagent.cli live-recover --confirm-live
python -m finagent.cli live-status
```

### Kill Switch Management

```bash
# Sign off on kill switch clearance
python -m finagent.cli kill-clear-signoff --role <investment|risk> \
    --clearance-id <id> --operator <name> --comment "<reason>"

# Execute kill switch clearance
python -m finagent.cli kill-clear --clearance-id <id> --confirm-clear
```

### Service

```bash
# Start API server
python -m finagent.cli serve [--host 127.0.0.1] [--port 8000]

# Scheduled daily pipeline
python scripts/scheduler.py [--run-once] [--date 2026-07-14]
```

---

## API Reference

The FastAPI application (`finagent/api.py`) exposes the following endpoints:

| Method | Endpoint | Description | Auth |
|--------|----------|-------------|------|
| `GET` | `/health` | Liveness check | None |
| `GET` | `/ready` | Readiness check (DB + services) | None |
| `GET` | `/reports/latest` | Latest daily report | API Key |
| `GET` | `/reports/{date}` | Report for specific date | API Key |
| `POST` | `/reports/{date}/publish` | Publish a report (HITL) | API Key + Role |
| `GET` | `/trace/{trace_id}` | Full trace replay | API Key |
| `POST` | `/kill-switch/clear` | Kill switch clearance | API Key + Dual Role |

All write endpoints require HMAC-signed requests with role-based access control via Ed25519 principal keyring.

### Health Check Example

```bash
curl http://127.0.0.1:8000/health
# {"status":"ok","version":"0.1.0"}

curl http://127.0.0.1:8000/ready
# {"operational_ready":true,"capital_ready":false,"checks":{...}}
```

---

## Production Deployment

### Prerequisites

1. **Data Source**: pyfinopen MySQL 5.7 database with PIT-adjusted historical data
2. **LLM API**: DeepSeek API key (OpenAI-compatible endpoint)
3. **Vector Store** (optional): pgvector for news embedding semantic search
4. **Broker Gateway**: Signed HTTP broker adapter for live trading

### Step-by-Step

```bash
# 1. Clone the repository
git clone https://github.com/chnoorlee/FinAgent-a-general-intelligent-agent-platform-for-securities-and-finance-.git FinAgent
cd FinAgent

# 2. Configure environment
cp .env.example .env
# Edit .env with production values:
#   - FINAGENT_MODE=live
#   - PYFINOPEN_* credentials
#   - DEEPSEEK_API_KEY
#   - FINAGENT_ALLOW_LIVE_TRADING=false  # Must remain false initially

# 3. Generate API principals
python scripts/generate_api_principal.py --name <name> --role <role> \
    --token-out secure/token.txt --fragment-out secure/principal.json

# 4. Initialize database schemas
# Run on backup instance first, verify, then apply to production:
mysql -h <host> -u <user> -p < scripts/pyfinopen_agent_schema.sql
mysql -h <host> -u <user> -p < scripts/pyfinopen_runtime_schema.sql

# 5. Run readiness check
python -m finagent.cli readiness
# Verify: operational_ready = true

# 6. Deploy with Docker
docker compose up --build -d

# 7. Verify
curl http://127.0.0.1:8000/ready
```

### Security Requirements

- API binds to `127.0.0.1` only; place behind TLS-terminating reverse proxy for external access
- Container runs as non-root (`finagent` user, UID 10001)
- File system is read-only (Docker `read_only: true`)
- All secrets via environment variables; no credentials in files or code
- External database connection uses minimum-privilege credentials
- Kill switch file must be on a persistent volume accessible to operations team

### Broker Gateway Integration

Before any live order is submitted:

1. Generate deployment fingerprint: `python -m finagent.execution.fingerprint`
2. Set `FINAGENT_BROKER_ADAPTER_CODE_HASH` to the fingerprint output
3. Run read-only pre-flight probe (queries account info and quotes only, no orders):
   ```bash
   python scripts/probe_broker_gateway.py --account <id> --symbol 600519 \
       --expected-host <gateway-host> --samples 3 --output secure/probe.json
   ```
4. Complete dual-human sandbox audit of all 15 broker scenarios
5. After all capital gates pass, enable with `FINAGENT_ALLOW_LIVE_TRADING=true`

---

## Development

### Setup

```bash
python -m venv .venv
.\.venv\Scripts\python -m pip install -e ".[dev]"
```

### Quality Gates

```bash
# Format check
python -m ruff format --check finagent scripts tests

# Lint
python -m ruff check finagent scripts tests

# Type-check (compileall)
python -m compileall -q finagent scripts

# Prompt contract validation
python scripts/validate_prompt_evals.py

# Full test suite
python -m pytest -v

# Coverage
python -m pytest --cov=finagent --cov-report=html
```

### Tech Stack

| Layer | Technology |
|-------|------------|
| **Runtime** | Python 3.11–3.12 |
| **Pipeline Orchestration** | LangGraph 0.6+ |
| **API Framework** | FastAPI 0.115+ |
| **Data** | Pandas 2.2+, NumPy 2.0+ |
| **Database** | SQLAlchemy 2.0+ (SQLite for demo, MySQL 5.7 for production) |
| **Vector Search** | pgvector + BAAI/bge-large-zh-v1.5 embeddings |
| **LLM** | DeepSeek Chat (Tier-1) + DeepSeek Reasoner (Tier-2), OpenAI-compatible API |
| **Cryptography** | Ed25519 (cryptography 49+) |
| **Scheduling** | APScheduler 3.10+ |
| **Container** | Docker, docker-compose |
| **CI/CD** | GitHub Actions |
| **Linting** | Ruff 0.9+ |

### Running Tests

```bash
# All tests
python -m pytest -q

# Specific test modules
python -m pytest tests/test_agents.py -v
python -m pytest tests/test_capital_gate.py -v
python -m pytest tests/test_backtest.py -v

# With coverage
python -m pytest --cov=finagent --cov-report=term
```

---

## Documentation

| Document | Description |
|----------|-------------|
| [`docs/architecture.md`](docs/architecture.md) | System architecture & 24-step implementation roadmap |
| [`docs/deployment_runbook.md`](docs/deployment_runbook.md) | Production deployment procedures |
| [`docs/broker_gateway_contract.md`](docs/broker_gateway_contract.md) | Broker gateway API specification |
| [`docs/capital_gate_runbook.md`](docs/capital_gate_runbook.md) | Capital gate evidence & signoff procedures |
| [`docs/acceptance_matrix.md`](docs/acceptance_matrix.md) | Itemized acceptance criteria |
| [`docs/profit_validation.md`](docs/profit_validation.md) | Profit validation methodology |
| [`docs/go_live_checklist.md`](docs/go_live_checklist.md) | Production go-live verification checklist |

---

## License & Disclaimer

**Proprietary License**. All rights reserved.

**⚠️ DISCLAIMER**: FinAgent is a quantitative research and hypothesis validation platform. It does not provide investment advice, make investment recommendations, or guarantee any trading outcome. The system is designed to produce auditable, traceable signals — not to promise profits. Any deployment involving real capital requires (1) out-of-sample validation, (2) full transaction cost accounting, (3) ≥60 paper trading sessions, (4) fresh data verification, and (5) multi-party human approval as enforced by the Capital Gate.

Past performance, including backtest results, does not guarantee future results. All trading involves risk of loss.

---

<div align="center">

**Built with LangGraph · FastAPI · DeepSeek · Ed25519**

</div>
