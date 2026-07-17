from pathlib import Path

from finagent.prompt_evals import REQUIRED_KINDS, validate_prompt_eval_suite

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def test_every_runtime_prompt_has_five_adversarial_eval_classes():
    result = validate_prompt_eval_suite(
        PROJECT_ROOT / "evals" / "prompt_cases.yaml", PROJECT_ROOT / "prompts"
    )
    assert result["valid"], result["errors"]
    assert result["prompt_count"] == 7
    assert result["case_count"] == 35
    assert all(item["case_count"] >= 5 for item in result["coverage"].values())
    assert all(set(item["kinds"]) == REQUIRED_KINDS for item in result["coverage"].values())
