from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from finagent.db import Database


def _identifier(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_]+", value):
        raise ValueError(f"unsafe database identifier: {value}")
    return value


@dataclass
class TableProfile:
    table: str
    rows: int | None
    primary_key: list[str]
    columns: list[str]
    date_column: str | None
    min_date: str | None
    max_date: str | None


class DatabaseProfiler:
    DATE_CANDIDATES = (
        "trade_date",
        "report_date",
        "publish_time",
        "date",
        "datetime",
        "created_at",
    )

    def __init__(self, db: Database):
        self.db = db

    def tables(self) -> list[str]:
        if self.db.dialect == "sqlite":
            rows = self.db.query(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            )
            return sorted(row["name"] for row in rows)
        rows = self.db.query("SHOW TABLES")
        return sorted(str(next(iter(row.values()))) for row in rows)

    def columns(self, table: str) -> list[dict[str, Any]]:
        table = _identifier(table)
        if self.db.dialect == "sqlite":
            return self.db.query(f"PRAGMA table_info({table})")
        return self.db.query(f"SHOW COLUMNS FROM {table}")

    def column_names(self, table: str) -> list[str]:
        return [str(row.get("name") or row.get("Field")) for row in self.columns(table)]

    @staticmethod
    def first_column(columns: list[str], candidates: tuple[str, ...]) -> str | None:
        lowered = {column.lower(): column for column in columns}
        return next((lowered[name] for name in candidates if name in lowered), None)

    def profile_table(self, table: str, exact_count: bool = False) -> TableProfile:
        table = _identifier(table)
        columns = self.columns(table)
        names = [str(row.get("name") or row.get("Field")) for row in columns]
        if self.db.dialect == "sqlite":
            primary = [str(row["name"]) for row in columns if int(row.get("pk") or 0)]
        else:
            primary = [str(row["Field"]) for row in columns if row.get("Key") == "PRI"]
        if exact_count or self.db.dialect == "sqlite":
            row_count = int(self.db.scalar(f"SELECT COUNT(*) FROM {table}") or 0)
        else:
            row_count = self.db.scalar(
                """SELECT table_rows FROM information_schema.tables
                WHERE table_schema=DATABASE() AND table_name=?""",
                (table,),
            )
            row_count = int(row_count) if row_count is not None else None
        date_column = next((name for name in self.DATE_CANDIDATES if name in names), None)
        min_date = max_date = None
        if date_column and row_count:
            span = self.db.one(
                f"SELECT MIN({date_column}) min_date,MAX({date_column}) max_date FROM {table}"
            )
            if span:
                min_date = str(span["min_date"]) if span["min_date"] is not None else None
                max_date = str(span["max_date"]) if span["max_date"] is not None else None
        return TableProfile(table, row_count, primary, names, date_column, min_date, max_date)

    def known_defects(self, tables: list[str]) -> list[dict[str, Any]]:
        results: list[dict[str, Any]] = []

        def result(name: str, status: str, evidence: str, sql: str) -> None:
            results.append({"defect": name, "status": status, "evidence": evidence, "sql": sql})

        market_sql = (
            "SELECT COUNT(*) rows_count,MIN(trade_date),MAX(trade_date) FROM market_data_history"
        )
        if "market_data_history" not in tables:
            result("未复权K线/复权表空", "无法验证", "market_data_history 表不存在", market_sql)
        else:
            columns = self.column_names("market_data_history")
            source_count = int(self.db.scalar("SELECT COUNT(*) FROM market_data_history") or 0)
            qfq_count = (
                int(self.db.scalar("SELECT COUNT(*) FROM sys_daily_price_qfq") or 0)
                if "sys_daily_price_qfq" in tables
                else 0
            )
            has_factor = any(
                "adj" in column.lower() or "qfq" in column.lower() for column in columns
            )
            status = "部分证实" if source_count and not has_factor else "证伪"
            result(
                "未复权K线/复权表空",
                status,
                f"source_rows={source_count}; source_has_adjust_field={has_factor}; qfq_rows={qfq_count}",
                market_sql + "; SELECT COUNT(*) FROM sys_daily_price_qfq",
            )

        adjustment = next((table for table in tables if "adjust" in table.lower()), None)
        if adjustment and "adjust_date" in self.column_names(adjustment):
            adjustment = _identifier(adjustment)
            sql = f"SELECT COUNT(*) total,SUM(adjust_date='1900-01-01') dirty FROM {adjustment}"
            total = int(self.db.scalar(f"SELECT COUNT(*) FROM {adjustment}") or 0)
            dirty = self.db.scalar(
                f"SELECT COUNT(*) FROM {adjustment} WHERE adjust_date='1900-01-01'"
            )
            ratio = int(dirty or 0) / max(total, 1)
            result(
                "adjust_date含1900-01-01",
                "证实" if dirty else "证伪",
                f"table={adjustment}; dirty_rows={dirty}; ratio={ratio:.4%}",
                sql,
            )
        else:
            result(
                "adjust_date含1900-01-01",
                "无法验证",
                "未发现含adjust_date的复权表",
                "SELECT COUNT(*) FROM <adjust_table> WHERE adjust_date='1900-01-01'",
            )

        financial_tables = [
            table
            for table in tables
            if any(token in table.lower() for token in ("balance", "income", "cash_flow"))
        ]
        inspected: list[str] = []
        missing_announce: list[str] = []
        for table in financial_tables:
            columns = self.column_names(table)
            if "report_date" not in columns:
                continue
            inspected.append(table)
            if not any(
                token in column.lower()
                for column in columns
                for token in ("announce", "publish", "disclosure")
            ):
                missing_announce.append(table)
        if not inspected:
            result(
                "三表缺真实披露日",
                "无法验证",
                "未发现含report_date的资产负债/利润/现金流表",
                "SHOW COLUMNS FROM <financial_table>",
            )
        else:
            result(
                "三表缺真实披露日",
                "证实" if len(missing_announce) == len(inspected) else "部分证实",
                f"inspected={inspected}; missing_announce={missing_announce}",
                "; ".join(f"SHOW COLUMNS FROM {_identifier(table)}" for table in inspected),
            )

        if "financial_indicators" not in tables:
            result(
                "financial_indicators空壳",
                "无法验证",
                "表不存在",
                "SELECT COUNT(*) FROM financial_indicators",
            )
        else:
            total = int(self.db.scalar("SELECT COUNT(*) FROM financial_indicators") or 0)
            result(
                "financial_indicators空壳",
                "证实" if total == 0 else "部分证实",
                f"row_count={total}; 非空表仍需逐估值字段检查空值率",
                "SELECT COUNT(*) FROM financial_indicators",
            )

        industry_table = "sw_stock_industry_update_his"
        if industry_table not in tables:
            result(
                "行业历史表列错位",
                "无法验证",
                "sw_stock_industry_update_his 表不存在",
                f"SELECT * FROM {industry_table} LIMIT 20",
            )
        else:
            columns = self.column_names(industry_table)
            name_column = self.first_column(
                columns, ("industry_name", "stock_name", "name", "sw_name")
            )
            if not name_column:
                result(
                    "行业历史表列错位",
                    "部分证实",
                    "未发现预期名称列",
                    f"SHOW COLUMNS FROM {industry_table}",
                )
            else:
                expression = (
                    f"CAST({_identifier(name_column)} AS CHAR) REGEXP "
                    "'^[0-9]{4}-[0-9]{2}-[0-9]{2}'"
                    if self.db.dialect == "mysql"
                    else f"CAST({_identifier(name_column)} AS TEXT) GLOB '????-??-??*'"
                )
                sql = f"SELECT COUNT(*) FROM {industry_table} WHERE {expression}"
                misplaced = int(self.db.scalar(sql) or 0)
                result(
                    "行业历史表列错位",
                    "证实" if misplaced else "证伪",
                    f"name_column={name_column}; date_like_rows={misplaced}",
                    sql,
                )

        if "securities_info" not in tables:
            result(
                "securities_info关键字段全空",
                "无法验证",
                "表不存在",
                "SELECT COUNT(*) FROM securities_info",
            )
        else:
            columns = self.column_names("securities_info")
            industry = self.first_column(columns, ("industry", "industry_name", "sw_industry"))
            listed = self.first_column(columns, ("list_date", "listing_date", "ipo_date"))
            inspected_columns = [column for column in (industry, listed) if column]
            if not inspected_columns:
                result(
                    "securities_info关键字段全空",
                    "部分证实",
                    "行业/上市日期字段不存在",
                    "SHOW COLUMNS FROM securities_info",
                )
            else:
                clauses = ",".join(
                    f"SUM(CASE WHEN {_identifier(column)} IS NOT NULL AND "
                    f"CAST({_identifier(column)} AS CHAR)<>'' THEN 1 ELSE 0 END) {column}_valid"
                    for column in inspected_columns
                )
                sql = f"SELECT COUNT(*) total,{clauses} FROM securities_info"
                counts = self.db.one(sql) or {}
                valid = sum(int(value or 0) for key, value in counts.items() if key != "total")
                result(
                    "securities_info关键字段全空",
                    "证实" if valid == 0 else "证伪",
                    json.dumps(counts, ensure_ascii=False, default=str),
                    sql,
                )

        index_table = next((table for table in tables if "index" in table.lower()), None)
        if not index_table:
            result(
                "指数成交额全为0",
                "无法验证",
                "未发现指数行情表",
                "SELECT COUNT(*),SUM(amount<>0) FROM <index_table>",
            )
        else:
            amount = self.first_column(self.column_names(index_table), ("amount", "turnover"))
            if not amount:
                result(
                    "指数成交额全为0",
                    "部分证实",
                    f"table={index_table}; 无成交额字段",
                    f"SHOW COLUMNS FROM {_identifier(index_table)}",
                )
            else:
                sql = (
                    f"SELECT COUNT(*) total,SUM(CASE WHEN {_identifier(amount)}<>0 "
                    f"THEN 1 ELSE 0 END) nonzero FROM {_identifier(index_table)}"
                )
                counts = self.db.one(sql) or {}
                result(
                    "指数成交额全为0",
                    "证实" if int(counts.get("nonzero") or 0) == 0 else "证伪",
                    f"table={index_table}; {counts}",
                    sql,
                )

        if "stock_news_em" not in tables:
            result(
                "新闻仅覆盖2025-12起",
                "无法验证",
                "stock_news_em 表不存在",
                "SELECT MIN(publish_time),MAX(publish_time),COUNT(*) FROM stock_news_em",
            )
        else:
            columns = self.column_names("stock_news_em")
            publish = self.first_column(
                columns, ("publish_time", "publish_date", "datetime", "date")
            )
            if not publish:
                result(
                    "新闻仅覆盖2025-12起",
                    "部分证实",
                    "未发现发布时间字段",
                    "SHOW COLUMNS FROM stock_news_em",
                )
            else:
                sql = (
                    f"SELECT MIN({_identifier(publish)}) min_date,"
                    f"MAX({_identifier(publish)}) max_date,COUNT(*) total FROM stock_news_em"
                )
                span = self.db.one(sql) or {}
                earliest = str(span.get("min_date") or "")[:10]
                result(
                    "新闻仅覆盖2025-12起",
                    "证实" if earliest >= "2025-12-01" else "证伪",
                    json.dumps(span, ensure_ascii=False, default=str),
                    sql,
                )
        return results

    def run(self, output: str | Path, exact_count: bool = False) -> dict[str, Any]:
        tables = self.tables()
        profiles = [self.profile_table(table, exact_count) for table in tables]
        defects = self.known_defects(tables)
        lines = [
            "# pyfinopen 数据缺陷实证报告",
            "",
            f"生成时间：{datetime.now(UTC).isoformat()}",
            f"计数口径：{'精确 COUNT(*)' if exact_count else 'SQLite精确/MySQL估算'}",
            "",
            "## 表体检",
            "",
            "| 表 | 行数 | 主键 | 日期字段 | 最早 | 最晚 | 字段数 |",
            "|---|---:|---|---|---|---|---:|",
        ]
        for item in profiles:
            lines.append(
                f"| {item.table} | {item.rows if item.rows is not None else 'unknown'} | "
                f"{','.join(item.primary_key) or '无'} | {item.date_column or '-'} | "
                f"{item.min_date or '-'} | {item.max_date or '-'} | {len(item.columns)} |"
            )
        lines.extend(
            [
                "",
                "## 已知缺陷验证",
                "",
                "| 缺陷 | 结论 | 证据 |",
                "|---|---|---|",
            ]
        )
        for item in defects:
            lines.append(f"| {item['defect']} | {item['status']} | {item['evidence']} |")
        lines.extend(
            [
                "",
                "## 可复现验证SQL",
                "",
            ]
        )
        for index, item in enumerate(defects, 1):
            lines.extend(
                [
                    f"### {index}. {item['defect']}",
                    "",
                    "```sql",
                    str(item["sql"]),
                    "```",
                    "",
                ]
            )
        lines.extend(["## 前3行样例", ""])
        for item in profiles:
            rows = self.db.query(f"SELECT * FROM {_identifier(item.table)} LIMIT 3")
            sample = json.dumps(rows, ensure_ascii=False, default=str)[:4000]
            lines.extend([f"### {item.table}", "", "```json", sample, "```", ""])
        new_defects = [
            item.table
            for item in profiles
            if not item.primary_key or item.rows == 0 or (item.date_column and not item.max_date)
        ]
        lines.extend(
            [
                "## 新发现缺陷候选",
                "",
                (
                    "、".join(new_defects)
                    if new_defects
                    else "本轮未自动发现空表、无主键或日期跨度缺失。"
                ),
                "",
                "## 结论边界",
                "",
                "任何标为“无法验证”的项都必须在生产接入时补充字段映射后重跑；不得据此假设缺陷不存在。",
            ]
        )
        path = Path(output)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return {"tables": len(profiles), "defects": defects, "output": str(path)}
