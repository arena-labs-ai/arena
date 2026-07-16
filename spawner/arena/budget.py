from dataclasses import dataclass, field
from typing import Any


@dataclass
class StageRecord:
    stage: str
    turns: int = 0
    cost_usd: float = 0.0
    duration_ms: int = 0
    outcome: str = "ok"
    note: str = ""


@dataclass
class SpawnMeta:
    """Per-stage execution data, aggregated into `Manifest.sdk_metadata` at
    the end of a successful run. Preserved on `SpawnError.meta` so a failed
    run can still surface what happened."""
    stages: list[StageRecord] = field(default_factory=list)

    def record(self, rec: StageRecord) -> None:
        self.stages.append(rec)

    def as_dict(self) -> dict[str, Any]:
        return {
            "stages": [vars(s) for s in self.stages],
            "total_cost_usd": sum(s.cost_usd for s in self.stages),
            "total_turns": sum(s.turns for s in self.stages),
            "total_duration_ms": sum(s.duration_ms for s in self.stages),
        }
