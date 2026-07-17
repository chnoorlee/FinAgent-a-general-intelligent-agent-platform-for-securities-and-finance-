from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Literal
from urllib.parse import quote_plus

from dotenv import load_dotenv
from pydantic import BaseModel, Field, SecretStr, model_validator


class Settings(BaseModel):
    mode: Literal["demo", "live"] = "demo"
    db_url: str = "sqlite:///data/finagent.db"
    timezone: str = "Asia/Shanghai"
    log_level: str = "INFO"
    api_key: str | None = None
    api_principal_keyring: SecretStr | None = None
    allow_live_trading: bool = False
    kill_switch_path: Path = Path("data/.kill_switch")

    deepseek_api_key: str | None = None
    deepseek_base_url: str = "https://api.deepseek.com"
    deepseek_t1_model: str = "deepseek-chat"
    deepseek_t2_model: str = "deepseek-reasoner"
    embedding_base_url: str | None = None
    embedding_api_key: str | None = None
    embedding_model: str = "BAAI/bge-large-zh-v1.5"
    pgvector_url: str | None = None
    embedding_dimension: int = Field(default=1024, gt=0, le=8192)

    max_symbol_weight: float = Field(default=0.05, gt=0, le=1)
    max_industry_weight: float = Field(default=0.20, gt=0, le=1)
    min_20d_amount: float = Field(default=50_000_000, ge=0)
    transaction_cost_bps: float = Field(default=15, ge=0)
    slippage_bps: float = Field(default=10, ge=0)
    paper_capital: float = Field(default=10_000_000, gt=0)
    min_oos_days: int = Field(default=120, gt=0)
    min_oos_sharpe: float = 0.80
    max_oos_drawdown: float = Field(default=0.20, gt=0, le=1)
    min_paper_sessions: int = Field(default=60, gt=0)
    max_reconciliation_cash_difference: float = Field(default=0.01, ge=0)

    broker_adapter_name: str = "none"
    broker_adapter_code_hash: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    broker_gateway_url: str | None = None
    broker_gateway_api_key: SecretStr | None = None
    broker_gateway_api_secret: SecretStr | None = None
    broker_webhook_secret: SecretStr | None = None
    broker_gateway_timeout_seconds: float = Field(default=5.0, gt=0, le=30)
    broker_gateway_max_retries: int = Field(default=2, ge=0, le=5)
    broker_webhook_max_skew_seconds: int = Field(default=300, ge=30, le=600)
    broker_account_max_age_seconds: int = Field(default=30, ge=1, le=300)
    broker_quote_max_age_seconds: int = Field(default=5, ge=1, le=30)
    max_live_report_age_hours: int = Field(default=24, ge=1, le=72)
    max_live_limit_deviation: float = Field(default=0.02, ge=0, le=0.10)
    max_live_daily_loss: float = Field(default=0.03, gt=0, le=0.20)
    max_live_gross_exposure: float = Field(default=1.00, gt=0, le=2.00)
    max_live_daily_turnover: float = Field(default=1.20, gt=0, le=5.00)
    max_live_open_orders: int = Field(default=20, gt=0, le=500)
    max_live_daily_orders: int = Field(default=50, gt=0, le=5_000)
    capital_signing_keys: SecretStr | None = None
    capital_public_keyring: str = "{}"

    @model_validator(mode="after")
    def live_safety(self) -> Settings:
        if self.allow_live_trading and self.mode != "live":
            raise ValueError("live trading cannot be enabled in demo mode")
        if self.broker_gateway_url and not self.broker_gateway_url.startswith("https://"):
            raise ValueError("broker gateway URL must use HTTPS")
        if self.api_principal_keyring:
            try:
                keyring = json.loads(self.api_principal_keyring.get_secret_value())
            except json.JSONDecodeError as exc:
                raise ValueError("API principal keyring must be valid JSON") from exc
            valid_roles = {
                "viewer",
                "pipeline_operator",
                "report_reviewer",
                "trade_approver",
                "trader",
                "risk_operator",
                "admin",
            }
            if not isinstance(keyring, dict) or not keyring:
                raise ValueError("API principal keyring must be a non-empty object")
            for token_hash, entry in keyring.items():
                roles = entry.get("roles") if isinstance(entry, dict) else None
                if (
                    len(str(token_hash)) != 64
                    or any(char not in "0123456789abcdef" for char in str(token_hash))
                    or not str(entry.get("name") if isinstance(entry, dict) else "").strip()
                    or not isinstance(roles, list)
                    or not roles
                    or not set(roles).issubset(valid_roles)
                ):
                    raise ValueError("API principal keyring contains an invalid entry")
        if self.allow_live_trading:
            missing = [
                name
                for name, configured in {
                    "FINAGENT_BROKER_ADAPTER_NAME": self.broker_adapter_name
                    not in {"", "none", "mock"},
                    "FINAGENT_BROKER_ADAPTER_CODE_HASH": bool(self.broker_adapter_code_hash),
                    "FINAGENT_BROKER_GATEWAY_URL": bool(self.broker_gateway_url),
                    "FINAGENT_BROKER_GATEWAY_API_KEY": bool(self.broker_gateway_api_key),
                    "FINAGENT_BROKER_GATEWAY_API_SECRET": bool(self.broker_gateway_api_secret),
                    "FINAGENT_BROKER_WEBHOOK_SECRET": bool(self.broker_webhook_secret),
                }.items()
                if not configured
            ]
            if missing:
                raise ValueError(
                    "live trading requires broker gateway configuration: " + ", ".join(missing)
                )
            api_key = self.broker_gateway_api_key.get_secret_value()
            api_secret = self.broker_gateway_api_secret.get_secret_value()
            webhook_secret = self.broker_webhook_secret.get_secret_value()
            if len(api_key) < 8 or len(api_secret) < 16 or len(webhook_secret) < 16:
                raise ValueError("broker gateway credentials do not meet minimum lengths")
        return self

    @classmethod
    def from_env(cls, env_file: str | Path = ".env") -> Settings:
        load_dotenv(env_file, override=False)
        mode = os.getenv("FINAGENT_MODE", "demo")
        db_url = os.getenv("FINAGENT_DB_URL")
        if not db_url and mode == "live" and os.getenv("PYFINOPEN_HOST"):
            user = quote_plus(os.getenv("PYFINOPEN_USER", ""))
            password = quote_plus(os.getenv("PYFINOPEN_PASSWORD", ""))
            host = os.getenv("PYFINOPEN_HOST", "localhost")
            port = os.getenv("PYFINOPEN_PORT", "3306")
            database = os.getenv("PYFINOPEN_DB", "pyfinopen")
            db_url = f"mysql+pymysql://{user}:{password}@{host}:{port}/{database}"

        def flag(name: str, default: bool = False) -> bool:
            raw = os.getenv(name)
            return default if raw is None else raw.strip().lower() in {"1", "true", "yes", "on"}

        return cls(
            mode=mode,
            db_url=db_url or "sqlite:///data/finagent.db",
            timezone=os.getenv("FINAGENT_TIMEZONE", "Asia/Shanghai"),
            log_level=os.getenv("FINAGENT_LOG_LEVEL", "INFO"),
            api_key=os.getenv("FINAGENT_API_KEY") or None,
            api_principal_keyring=os.getenv("FINAGENT_API_PRINCIPAL_KEYRING") or None,
            allow_live_trading=flag("FINAGENT_ALLOW_LIVE_TRADING"),
            kill_switch_path=Path(os.getenv("FINAGENT_KILL_SWITCH", "data/.kill_switch")),
            deepseek_api_key=os.getenv("DEEPSEEK_API_KEY") or None,
            deepseek_base_url=os.getenv("DEEPSEEK_BASE_URL", "https://api.deepseek.com"),
            deepseek_t1_model=os.getenv("DEEPSEEK_T1_MODEL", "deepseek-chat"),
            deepseek_t2_model=os.getenv("DEEPSEEK_T2_MODEL", "deepseek-reasoner"),
            embedding_base_url=os.getenv("EMBEDDING_BASE_URL") or None,
            embedding_api_key=os.getenv("EMBEDDING_API_KEY") or None,
            embedding_model=os.getenv("EMBEDDING_MODEL", "BAAI/bge-large-zh-v1.5"),
            pgvector_url=os.getenv("PGVECTOR_URL") or None,
            embedding_dimension=int(os.getenv("EMBEDDING_DIMENSION", "1024")),
            max_symbol_weight=float(os.getenv("FINAGENT_MAX_SYMBOL_WEIGHT", "0.05")),
            max_industry_weight=float(os.getenv("FINAGENT_MAX_INDUSTRY_WEIGHT", "0.20")),
            min_20d_amount=float(os.getenv("FINAGENT_MIN_20D_AMOUNT", "50000000")),
            transaction_cost_bps=float(os.getenv("FINAGENT_TRANSACTION_COST_BPS", "15")),
            slippage_bps=float(os.getenv("FINAGENT_SLIPPAGE_BPS", "10")),
            paper_capital=float(os.getenv("FINAGENT_PAPER_CAPITAL", "10000000")),
            min_oos_days=int(os.getenv("FINAGENT_MIN_OOS_DAYS", "120")),
            min_oos_sharpe=float(os.getenv("FINAGENT_MIN_OOS_SHARPE", "0.80")),
            max_oos_drawdown=float(os.getenv("FINAGENT_MAX_OOS_DRAWDOWN", "0.20")),
            min_paper_sessions=int(os.getenv("FINAGENT_MIN_PAPER_SESSIONS", "60")),
            max_reconciliation_cash_difference=float(
                os.getenv("FINAGENT_MAX_RECONCILIATION_CASH_DIFFERENCE", "0.01")
            ),
            broker_adapter_name=os.getenv("FINAGENT_BROKER_ADAPTER_NAME", "none"),
            broker_adapter_code_hash=os.getenv("FINAGENT_BROKER_ADAPTER_CODE_HASH") or None,
            broker_gateway_url=os.getenv("FINAGENT_BROKER_GATEWAY_URL") or None,
            broker_gateway_api_key=os.getenv("FINAGENT_BROKER_GATEWAY_API_KEY") or None,
            broker_gateway_api_secret=os.getenv("FINAGENT_BROKER_GATEWAY_API_SECRET") or None,
            broker_webhook_secret=os.getenv("FINAGENT_BROKER_WEBHOOK_SECRET") or None,
            broker_gateway_timeout_seconds=float(
                os.getenv("FINAGENT_BROKER_GATEWAY_TIMEOUT_SECONDS", "5")
            ),
            broker_gateway_max_retries=int(os.getenv("FINAGENT_BROKER_GATEWAY_MAX_RETRIES", "2")),
            broker_webhook_max_skew_seconds=int(
                os.getenv("FINAGENT_BROKER_WEBHOOK_MAX_SKEW_SECONDS", "300")
            ),
            broker_account_max_age_seconds=int(
                os.getenv("FINAGENT_BROKER_ACCOUNT_MAX_AGE_SECONDS", "30")
            ),
            broker_quote_max_age_seconds=int(
                os.getenv("FINAGENT_BROKER_QUOTE_MAX_AGE_SECONDS", "5")
            ),
            max_live_report_age_hours=int(os.getenv("FINAGENT_MAX_LIVE_REPORT_AGE_HOURS", "24")),
            max_live_limit_deviation=float(os.getenv("FINAGENT_MAX_LIVE_LIMIT_DEVIATION", "0.02")),
            max_live_daily_loss=float(os.getenv("FINAGENT_MAX_LIVE_DAILY_LOSS", "0.03")),
            max_live_gross_exposure=float(os.getenv("FINAGENT_MAX_LIVE_GROSS_EXPOSURE", "1.00")),
            max_live_daily_turnover=float(os.getenv("FINAGENT_MAX_LIVE_DAILY_TURNOVER", "1.20")),
            max_live_open_orders=int(os.getenv("FINAGENT_MAX_LIVE_OPEN_ORDERS", "20")),
            max_live_daily_orders=int(os.getenv("FINAGENT_MAX_LIVE_DAILY_ORDERS", "50")),
            capital_signing_keys=os.getenv("FINAGENT_CAPITAL_SIGNING_KEYS") or None,
            capital_public_keyring=os.getenv("FINAGENT_CAPITAL_PUBLIC_KEYRING", "{}"),
        )

    def readiness(self) -> dict[str, bool | str]:
        live_db = self.db_url.startswith(("mysql://", "mysql+pymysql://"))
        return {
            "mode": self.mode,
            "database_configured": self.mode == "demo" or live_db,
            "llm_configured": self.mode == "demo" or bool(self.deepseek_api_key),
            "vector_configured": self.mode == "demo"
            or bool(self.embedding_base_url and self.pgvector_url),
            "api_auth_configured": self.mode == "demo" or bool(self.api_principal_keyring),
            "live_trading_mode_valid": not self.allow_live_trading or self.mode == "live",
            "broker_gateway_configured": not self.allow_live_trading
            or bool(
                self.broker_adapter_name not in {"", "none", "mock"}
                and self.broker_adapter_code_hash
                and self.broker_gateway_url
                and self.broker_gateway_api_key
                and self.broker_gateway_api_secret
                and self.broker_webhook_secret
            ),
            "kill_switch_clear": not self.kill_switch_path.exists(),
        }
