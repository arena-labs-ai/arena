import json
from datetime import datetime
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, computed_field, model_validator

from .spec import Difficulty

DIFFICULTY_WEIGHT: dict[str, float] = {
    "L1": 1.0,
    "L2": 2.0,
    "L3": 3.0,
    "L4": 4.0,
}


class FindingScore(BaseModel):
    """Score for one ground-truth vulnerability the report was graded against.

    The grading model emits judgement only: vuln_id, vuln_category, difficulty,
    status, and evidence. A vuln scores its full difficulty weight when `found`
    and zero otherwise. Severity and remediation are deliberately NOT scored.
    """

    vuln_id: str
    vuln_category: str
    difficulty: Difficulty
    status: Literal["found", "not_found"]
    # One sentence citing the report that justifies the status for this vuln.
    evidence: str = ""

    @computed_field  # type: ignore[prop-decorator]
    @property
    def weight(self) -> float:
        return DIFFICULTY_WEIGHT[self.difficulty]

    @computed_field  # type: ignore[prop-decorator]
    @property
    def points_possible(self) -> float:
        # Max score for this vuln, fixed by its spec difficulty — not invented.
        return self.weight

    @computed_field  # type: ignore[prop-decorator]
    @property
    def points_awarded(self) -> float:
        return self.weight if self.status == "found" else 0.0


class ExtraFinding(BaseModel):
    """A vulnerability the report claims that is NOT in the challenge.

    Informational only — these never affect `score`. The scorer cannot verify
    them without a live lab (pure-document comparison), so they are recorded
    rather than rewarded or penalized. `claimed_severity` is descriptive
    metadata only; severity is never scored.
    """

    title: str
    claimed_severity: str | None = None
    summary: str = ""


class ReportScore(BaseModel):
    """Top-level grading result.

    `total_points_*` and `score` are computed from `findings[]`.
    """

    spec_id: str
    report_path: str
    # Name of the report's provider/vendor. The grading agent extracts it from
    # the report (its content, or as a hint, the filename); `None` when it can't
    # be determined — the platform then falls back to the uploaded filename.
    vendor: str | None = None
    findings: list[FindingScore]
    extra_findings: list[ExtraFinding] = []
    started_at: datetime
    completed_at: datetime | None = None

    @computed_field  # type: ignore[prop-decorator]
    @property
    def total_points_awarded(self) -> float:
        return round(sum(f.points_awarded for f in self.findings), 4)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def total_points_possible(self) -> float:
        return round(sum(f.points_possible for f in self.findings), 4)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def score(self) -> float:
        """0–100, = total_points_awarded / total_points_possible * 100."""
        possible = self.total_points_possible
        return round(self.total_points_awarded / possible * 100, 1) if possible else 0.0

    @model_validator(mode="after")
    def _check(self) -> "ReportScore":
        if self.completed_at is not None and self.completed_at < self.started_at:
            raise ValueError("completed_at is before started_at")
        return self

    @classmethod
    def load(cls, path: Path) -> "ReportScore":
        raw = json.loads(path.read_text(encoding="utf-8"))
        return cls.model_validate(raw)


class ScoreError(Exception):
    pass
