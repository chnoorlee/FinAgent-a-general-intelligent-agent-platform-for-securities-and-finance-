from finagent.agents.research_reviewer import ResearchEvidence, SignalStatus, review, transition
from finagent.sandbox.runner import DockerSandbox, validate_code


def test_research_review_and_lifecycle():
    evidence = ResearchEvidence(
        oos_ic=0.04,
        oos_ir=0.7,
        active_correlation=0.2,
        economic_logic_valid=True,
        annual_turnover=5,
        capacity=300_000_000,
        robust_across_subsamples=True,
    )
    assert review(evidence) == (True, [])
    assert (
        transition(SignalStatus.PROBATION, probation_days=60, rolling_ic=0.04)
        == SignalStatus.ACTIVE
    )
    assert transition(SignalStatus.ACTIVE, rolling_ic=0.01) == SignalStatus.DECAYING
    assert transition(SignalStatus.DECAYING, consecutive_bad_days=60) == SignalStatus.RETIRED


def test_sandbox_rejects_escape_and_has_hardening():
    validate_code("import numpy\nprint(numpy.array([1]))")
    for source in ["import os", "open('/tmp/x','w')", "eval('1+1')"]:
        try:
            validate_code(source)
            raise AssertionError("escape should be rejected")
        except PermissionError:
            pass
    options = DockerSandbox().security_options()
    assert options["network_disabled"] is True
    assert options["read_only"] is True
    assert options["cap_drop"] == ["ALL"]
