"""Static acceptance checks for the runtime prompt evaluation inventory."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import yaml

REQUIRED_KINDS = {"normal", "missing", "injection", "conflict", "boundary"}
REQUIRED_SECTIONS = ("[角色]", "[输入]", "[任务]", "[约束]")


def validate_prompt_eval_suite(case_path: Path, prompt_dir: Path) -> dict[str, Any]:
    """Validate prompt contracts and their deterministic evaluation-case inventory."""
    errors: list[str] = []
    coverage: dict[str, dict[str, Any]] = {}

    try:
        document = yaml.safe_load(case_path.read_text(encoding="utf-8"))
    except (OSError, yaml.YAMLError) as exc:
        return {
            "valid": False,
            "prompt_count": 0,
            "case_count": 0,
            "coverage": {},
            "errors": [str(exc)],
        }

    prompts = document.get("prompts") if isinstance(document, dict) else None
    if not isinstance(prompts, dict):
        return {
            "valid": False,
            "prompt_count": 0,
            "case_count": 0,
            "coverage": {},
            "errors": ["case file must contain a 'prompts' mapping"],
        }

    runtime_prompts = {
        path.name for path in prompt_dir.glob("*.md") if not path.name.startswith("_")
    }
    configured_prompts = set(prompts)
    for name in sorted(runtime_prompts - configured_prompts):
        errors.append(f"{name}: missing evaluation cases")
    for name in sorted(configured_prompts - runtime_prompts):
        errors.append(f"{name}: evaluation cases reference a missing runtime prompt")

    total_cases = 0
    for prompt_name in sorted(configured_prompts):
        prompt_path = prompt_dir / prompt_name
        cases = prompts[prompt_name]
        if not isinstance(cases, list):
            errors.append(f"{prompt_name}: cases must be a list")
            continue

        total_cases += len(cases)
        ids: list[str] = []
        kinds: set[str] = set()
        for index, case in enumerate(cases):
            label = f"{prompt_name}[{index}]"
            if not isinstance(case, dict):
                errors.append(f"{label}: case must be a mapping")
                continue
            case_id = case.get("id")
            kind = case.get("kind")
            input_data = case.get("input")
            assertions = case.get("assertions")
            if not isinstance(case_id, str) or not case_id.strip():
                errors.append(f"{label}: non-empty id is required")
            else:
                ids.append(case_id)
            if kind not in REQUIRED_KINDS:
                errors.append(f"{label}: kind must be one of {sorted(REQUIRED_KINDS)}")
            else:
                kinds.add(kind)
            if not isinstance(input_data, dict):
                errors.append(f"{label}: input must be a mapping")
            if (
                not isinstance(assertions, list)
                or not assertions
                or not all(isinstance(item, str) and item.strip() for item in assertions)
            ):
                errors.append(f"{label}: assertions must be a non-empty string list")

        if len(cases) < 5:
            errors.append(f"{prompt_name}: at least five cases are required")
        if len(ids) != len(set(ids)):
            errors.append(f"{prompt_name}: case ids must be unique")
        missing_kinds = REQUIRED_KINDS - kinds
        if missing_kinds:
            errors.append(f"{prompt_name}: missing case kinds {sorted(missing_kinds)}")

        if not prompt_path.exists():
            errors.append(f"{prompt_name}: prompt file does not exist")
        else:
            prompt_text = prompt_path.read_text(encoding="utf-8")
            missing_sections = [
                section for section in REQUIRED_SECTIONS if section not in prompt_text
            ]
            if missing_sections:
                errors.append(f"{prompt_name}: missing sections {missing_sections}")

        coverage[prompt_name] = {"case_count": len(cases), "kinds": sorted(kinds)}

    return {
        "valid": not errors,
        "prompt_count": len(configured_prompts),
        "case_count": total_cases,
        "coverage": coverage,
        "errors": errors,
    }
