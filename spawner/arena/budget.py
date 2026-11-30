from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from enum import StrEnum
from pathlib import Path
from time import monotonic
from typing import Any, Literal

from pydantic import BaseModel

RUN_METRICS_FILE = "run_metrics.json"


class StageRole(StrEnum):
    DESIGN = "design"
    IMPLEMENT = "implement"
    VERIFY = "verify"


# Keyed by the stage name's first `:`-segment (`feature:<vuln>:fix0` → `feature`).
_ROLE_BY_STAGE_KIND: dict[str, StageRole] = {
    "planner": StageRole.DESIGN,
    "feature_planner": StageRole.DESIGN,
    "skeleton": StageRole.IMPLEMENT,
    "feature": StageRole.IMPLEMENT,
    "supporting": StageRole.IMPLEMENT,
    "usability": StageRole.VERIFY,
    "exploit": StageRole.VERIFY,
    "sanity": StageRole.VERIFY,
}


def role_for_stage(stage: str) -> StageRole:
    return _ROLE_BY_STAGE_KIND[stage.split(":", 1)[0]]


class StageRecord(BaseModel):
    stage: str
    role: StageRole
    turns: int = 0
    cost_usd: float = 0.0
    duration_ms: int = 0
    outcome: str = "ok"
    note: str = ""
    input_tokens: int | None = None
    output_tokens: int | None = None
    cache_read_input_tokens: int | None = None
    cache_creation_input_tokens: int | None = None


class PhaseRecord(BaseModel):
    name: str
    started_ms: int
    duration_ms: int
    completed: bool


class ValidationRound(BaseModel):
    round: int
    checked: int = 0
    passed_usability: int = 0
    exploit_checked: int = 0
    passed_exploit: int = 0
    # None until the round completes, so an aborted round never reads as a pass.
    failed: int | None = None
    sent_to_fix: int = 0


class RunMetrics(BaseModel):
    """Schema of `work/run_metrics.json`, written on every spawn, ok or failed."""

    schema_version: Literal[1] = 1
    outcome: str
    failure_detail: str | None = None
    pipeline_wall_clock_ms: int
    # Sum of stage durations; parallel stages overlap, so it exceeds wall-clock.
    total_duration_ms: int
    total_cost_usd: float
    total_turns: int
    cost_usd_by_role: dict[StageRole, float]
    features: int
    validation_rounds: int
    fix_sessions: int
    first_pass_validation_rate: float | None
    phases: list[PhaseRecord]
    rounds: list[ValidationRound]
    stages: list[StageRecord]


@dataclass
class SpawnMeta:
    """Per-run execution data: stage records feed `Manifest.sdk_metadata`, and
    the whole of it feeds `run_metrics.json`. Preserved on `SpawnError.meta` so
    a failed run can still surface what happened."""

    stages: list[StageRecord] = field(default_factory=list)
    phases: list[PhaseRecord] = field(default_factory=list)
    rounds: list[ValidationRound] = field(default_factory=list)
    features: int = 0
    fix_sessions: int = 0
    started_at: float = field(default_factory=lambda: monotonic())

    def record(self, rec: StageRecord) -> None:
        self.stages.append(rec)

    def elapsed_ms(self) -> int:
        return int((monotonic() - self.started_at) * 1000)

    @contextmanager
    def phase(self, name: str) -> Iterator[None]:
        started_ms = self.elapsed_ms()
        completed = False
        try:
            yield
            completed = True
        finally:
            self.phases.append(
                PhaseRecord(
                    name=name,
                    started_ms=started_ms,
                    duration_ms=self.elapsed_ms() - started_ms,
                    completed=completed,
                )
            )

    def begin_round(self) -> ValidationRound:
        round_record = ValidationRound(round=len(self.rounds))
        self.rounds.append(round_record)
        return round_record

    def current_round(self) -> ValidationRound:
        return self.rounds[-1] if self.rounds else self.begin_round()

    def as_dict(self) -> dict[str, Any]:
        return {
            "stages": [s.model_dump(mode="json") for s in self.stages],
            "total_cost_usd": sum(s.cost_usd for s in self.stages),
            "total_turns": sum(s.turns for s in self.stages),
            "total_duration_ms": sum(s.duration_ms for s in self.stages),
            "pipeline_wall_clock_ms": self.elapsed_ms(),
        }

    def run_metrics(self, *, outcome: str, failure_detail: str | None = None) -> RunMetrics:
        round_zero_failed = self.rounds[0].failed if self.rounds else None
        first_pass_rate = (
            (self.features - round_zero_failed) / self.features
            if round_zero_failed is not None and self.features
            else None
        )
        return RunMetrics(
            outcome=outcome,
            failure_detail=failure_detail,
            pipeline_wall_clock_ms=self.elapsed_ms(),
            total_duration_ms=sum(s.duration_ms for s in self.stages),
            total_cost_usd=sum(s.cost_usd for s in self.stages),
            total_turns=sum(s.turns for s in self.stages),
            cost_usd_by_role={
                role: sum(s.cost_usd for s in self.stages if s.role == role)
                for role in StageRole
            },
            features=self.features,
            validation_rounds=len(self.rounds),
            fix_sessions=self.fix_sessions,
            first_pass_validation_rate=first_pass_rate,
            phases=self.phases,
            rounds=self.rounds,
            stages=self.stages,
        )

    def write_run_metrics(
        self, workdir: Path, *, outcome: str, failure_detail: str | None = None
    ) -> None:
        metrics = self.run_metrics(outcome=outcome, failure_detail=failure_detail)
        (workdir / RUN_METRICS_FILE).write_text(
            metrics.model_dump_json(indent=2), encoding="utf-8"
        )
