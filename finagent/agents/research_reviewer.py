from __future__ import annotations

from enum import StrEnum

from pydantic import BaseModel, Field


class SignalStatus(StrEnum):
    PROBATION = "probation"
    ACTIVE = "active"
    DECAYING = "decaying"
    RETIRED = "retired"


class ResearchEvidence(BaseModel):
    oos_ic: float
    oos_ir: float
    active_correlation: float = Field(ge=-1, le=1)
    economic_logic_valid: bool
    annual_turnover: float = Field(ge=0)
    capacity: float = Field(ge=0)
    robust_across_subsamples: bool


def review(evidence: ResearchEvidence) -> tuple[bool, list[str]]:
    failures: list[str] = []
    if evidence.oos_ic < 0.03 or evidence.oos_ir < 0.5:
        failures.append("样本外IC/IR未达标")
    if abs(evidence.active_correlation) >= 0.6:
        failures.append("与存量信号相关性过高")
    if not evidence.economic_logic_valid:
        failures.append("经济逻辑不成立")
    if evidence.annual_turnover >= 12 or evidence.capacity < 200_000_000:
        failures.append("换手或容量未达标")
    if not evidence.robust_across_subsamples:
        failures.append("分年或分行业稳健性不足")
    return not failures, failures


def transition(
    status: SignalStatus,
    *,
    probation_days: int = 0,
    rolling_ic: float = 0.0,
    consecutive_bad_days: int = 0,
) -> SignalStatus:
    if status == SignalStatus.RETIRED:
        return status
    if consecutive_bad_days >= 60:
        return SignalStatus.RETIRED
    if rolling_ic < 0.02 and status in {SignalStatus.ACTIVE, SignalStatus.DECAYING}:
        return SignalStatus.DECAYING
    if status == SignalStatus.PROBATION and probation_days >= 60 and rolling_ic >= 0.03:
        return SignalStatus.ACTIVE
    return status
