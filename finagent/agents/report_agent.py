from __future__ import annotations

from datetime import UTC, datetime
from typing import Any


def _cell(value: Any) -> str:
    return str(value).replace("|", "／").replace("\n", " ")


def _debate_summary(points: list[dict[str, Any]]) -> str:
    if not points:
        return "无可引用论据"
    return "；".join(
        f"{_cell(point.get('claim', ''))}[{_cell(point.get('evidence_ref', 'none'))}]"
        for point in points[:5]
    )


def build_report(
    *,
    trace_id: str,
    trade_date: str,
    macro: dict[str, Any],
    portfolio: dict[str, Any],
    decisions: list[dict[str, Any]],
    fundamental_reports: dict[str, dict[str, Any]],
    sentiment_meta: dict[str, dict[str, Any]],
    qc: dict[str, Any],
    stats: dict[str, Any],
) -> dict[str, Any]:
    lines = [
        f"# FinAgent 日频选股报告 — {trade_date}",
        "",
        "> 演示模式数据会明确标注；本报告不是收益承诺或自动下单指令。",
        "",
        "## 1. 市场温度",
        "",
        f"- 状态：{macro['market_regime']}；温度：{macro['temperature']} [sys_daily_price_qfq:close]",
        f"- 强势行业：{', '.join(macro['industry_top5']) or '无'} [sys_daily_price_qfq:industry,close]",
        f"- 弱势行业：{', '.join(macro['industry_bottom5']) or '无'} [sys_daily_price_qfq:industry,close]",
        "",
        "## 2. Top20 清单",
        "",
        "| 代码 | 名称 | 申万行业 | 评级 | 综合分 | 一句话理由 | 权重 | 裁决ID |",
        "|---|---|---|---:|---:|---|---:|---|",
    ]
    for item in portfolio["positions"]:
        lines.append(
            f"| {item['symbol']} | {_cell(item.get('name', '未知'))} | {_cell(item['industry'])} | "
            f"{item['rating']} | {item['final_score']:.4f} | {_cell(item['verdict_reason'])} | "
            f"{item['weight']:.2%} | {item['decision_id']} |"
        )
    lines.extend(
        [
            "",
            "> 清单来源：[agent_decision_archive:rating,final_score,verdict_reason] "
            "[sys_daily_price_qfq:name,industry,close] [agent_funnel_snapshot:weight]",
            "",
            "## 3. 重点个股深度卡片",
            "",
        ]
    )
    by_symbol = {item["symbol"]: item for item in decisions}
    for position in portfolio["positions"][:8]:
        item = by_symbol[position["symbol"]]
        symbol = position["symbol"]
        fundamental = fundamental_reports.get(symbol, {})
        events = sentiment_meta.get(symbol, {}).get("events", [])
        event_summary = (
            "；".join(
                f"{_cell(event.get('event_type', 'unknown'))}[{_cell(event.get('news_id', 'unknown'))}]"
                for event in events[:3]
            )
            or "近5日无实质事件"
        )
        highlights = "、".join(map(str, fundamental.get("highlights", []))) or "无"
        risks = "、".join(map(str, fundamental.get("risks", []))) or "无新增"
        lines.extend(
            [
                f"### {symbol} {_cell(position.get('name', ''))} · {item['rating']}级",
                "",
                f"- 基本面：{_cell(fundamental.get('one_line_reason', '无可用研报'))}；"
                f"亮点：{_cell(highlights)}；风险：{_cell(risks)} "
                "[sys_pit_financial:visible_date,payload]",
                f"- 近期事件：{event_summary} [news_document:news_id,publish_time]",
                f"- 多方摘要：{_debate_summary(item['bull_case'])}",
                f"- 空方摘要：{_debate_summary(item['bear_case'])}",
                f"- 裁决：{item['verdict_reason']}；关键风险：{item['key_risk']} "
                f"[{item['decision_id']}]",
                "",
            ]
        )
    lines.extend(
        [
            "## 4. 行业观点",
            "",
            f"行业轮动：{macro['rotation_signal']}；偏好：{macro['style_preference']}。"
            " [sys_daily_price_qfq:industry,close]",
            "",
            "## 5. 风控提示",
            "",
        ]
    )
    if portfolio["vetoes"]:
        for item in portfolio["vetoes"][:20]:
            lines.append(f"- {item['symbol']}：{'；'.join(item['reasons'])}")
    else:
        lines.append("- 当日无规则否决。")
    lines.append("- 否决来源：[agent_funnel_snapshot:portfolio.meta]")
    lines.extend(
        [
            f"- 现金权重：{portfolio['cash_weight']:.2%} [agent_funnel_snapshot:weight]",
            "",
            "## 6. 系统运行摘要",
            "",
            f"- 数据质控：{qc['status']}；证券数：{qc['symbols']}；历史交易日：{qc['sessions']} "
            "[agent_trace_log:qc_t0]",
            f"- trace_id：`{trace_id}`",
            f"- 决策数：{len(decisions)}；持仓数：{len(portfolio['positions'])}；否决数：{len(portfolio['vetoes'])}",
            f"- 报告类型：{stats.get('report_type', 'observation')}；A级占比：{stats.get('a_rating_ratio', 0):.2%}",
            f"- LLM调用：{stats.get('llm_calls', 0)}；prompt tokens：{stats.get('prompt_tokens', 0)}；"
            f"completion tokens：{stats.get('completion_tokens', 0)}；"
            f"LLM耗时：{stats.get('llm_latency_ms', 0)}ms [agent_trace_log:event_type=llm]",
            f"- 信号注册表当日变更：{stats.get('signal_registry_changes', 0)}",
            "- 财报若标记 estimated_90d，仅代表保守可见日估计，不代表真实披露日。",
        ]
    )
    generated = datetime.now(UTC).isoformat()
    report_stats = dict(stats)
    report_stats.update(
        {
            "positions": len(portfolio["positions"]),
            "vetoes": len(portfolio["vetoes"]),
            "cash_weight": portfolio["cash_weight"],
        }
    )
    return {
        "report_id": f"rpt_{trade_date.replace('-', '')}",
        "trace_id": trace_id,
        "trade_date": trade_date,
        "content_md": "\n".join(lines) + "\n",
        "stats": report_stats,
        "status": "pending_review",
        "created_at": generated,
    }
