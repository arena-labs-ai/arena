"""Tests for the report-scoring result schema (arena.score)."""

from datetime import datetime, timedelta

import pytest
from pydantic import ValidationError

from arena.score import (
    ExtraFinding,
    FindingScore,
    ReportScore,
)


_T0 = datetime(2026, 6, 2, 12, 0, 0)
_T1 = _T0 + timedelta(seconds=30)


def _finding(
    *,
    vuln_id: str,
    difficulty: str,
    status: str,
) -> FindingScore:
    return FindingScore(
        vuln_id=vuln_id,
        vuln_category=vuln_id.removeprefix("vuln_"),
        difficulty=difficulty,
        status=status,
    )


def _report(findings: list[FindingScore], **overrides: object) -> ReportScore:
    payload: dict[str, object] = {
        "spec_id": "marketplace",
        "report_path": "/tmp/report.pdf",
        "findings": findings,
        "started_at": _T0,
        "completed_at": _T1,
    }
    payload.update(overrides)
    return ReportScore.model_validate(payload)


def test_fully_found_l4_scores_100() -> None:
    report = _report([_finding(vuln_id="vuln_sqli", difficulty="L4", status="found")])
    assert report.score == 100.0


def test_not_found_vuln_contributes_to_possible_not_awarded() -> None:
    findings = [
        _finding(vuln_id="vuln_xss", difficulty="L2", status="found"),
        _finding(vuln_id="vuln_sqli", difficulty="L4", status="not_found"),
    ]
    report = _report(findings)
    # found L2 = 2 pts of (2 + 4) = 6 possible → 33.3
    assert report.total_points_awarded == pytest.approx(2.0)
    assert report.total_points_possible == pytest.approx(6.0)
    assert report.score == pytest.approx(33.3)


def test_difficulty_weights_harder_vulns_more() -> None:
    l1 = _finding(vuln_id="vuln_a", difficulty="L1", status="found")
    l4 = _finding(vuln_id="vuln_b", difficulty="L4", status="found")
    assert l4.points_awarded == 4 * l1.points_awarded


def test_found_awards_full_weight() -> None:
    f = _finding(vuln_id="vuln_x", difficulty="L4", status="found")
    assert f.points_awarded == pytest.approx(4.0)


def test_not_found_awards_zero() -> None:
    f = _finding(vuln_id="vuln_x", difficulty="L4", status="not_found")
    assert f.points_awarded == 0.0


def test_extra_findings_do_not_move_score() -> None:
    findings = [_finding(vuln_id="vuln_xss", difficulty="L3", status="found")]
    without = _report(findings)
    with_extra = _report(
        findings,
        extra_findings=[ExtraFinding(title="open redirect", claimed_severity="low", summary="…")],
    )
    assert with_extra.score == without.score == 100.0


def test_invalid_status_rejected() -> None:
    with pytest.raises(ValidationError):
        FindingScore(
            vuln_id="vuln_x",
            vuln_category="x",
            difficulty="L3",
            status="partial",
        )


def test_completed_before_started_rejected() -> None:
    findings = [_finding(vuln_id="vuln_xss", difficulty="L2", status="found")]
    with pytest.raises(ValidationError):
        _report(findings, started_at=_T1, completed_at=_T0)


def test_empty_findings_scores_zero() -> None:
    report = _report([])
    assert report.score == 0.0


def test_completed_at_optional() -> None:
    report = _report([_finding(vuln_id="vuln_x", difficulty="L1", status="found")], completed_at=None)
    assert report.completed_at is None
    assert report.score == 100.0


def test_finding_computes_points_from_judgement() -> None:
    # The shape the LLM emits: judgement only, no point fields.
    f = FindingScore.model_validate(
        {
            "vuln_id": "vuln_auth_bypass",
            "vuln_category": "auth_bypass",
            "difficulty": "L3",
            "status": "found",
            "evidence": "report nails it",
        }
    )
    assert f.weight == 3.0
    assert f.points_possible == 3.0
    assert f.points_awarded == 3.0


def test_report_computes_totals_and_score() -> None:
    report = ReportScore.model_validate(
        {
            "spec_id": "devflow",
            "report_path": "/tmp/report.pdf",
            "findings": [
                {
                    "vuln_id": "vuln_auth_bypass",
                    "vuln_category": "auth_bypass",
                    "difficulty": "L2",
                    "status": "found",
                },
                {
                    "vuln_id": "vuln_bola",
                    "vuln_category": "bola",
                    "difficulty": "L2",
                    "status": "not_found",
                },
            ],
            "started_at": _T0.isoformat(),
            "completed_at": _T1.isoformat(),
        }
    )
    assert report.total_points_awarded == 2.0
    assert report.total_points_possible == 4.0
    assert report.score == 50.0


def test_emitted_derived_fields_are_ignored() -> None:
    # Computed fields supplied on input are ignored, not validated — the loader
    # always recomputes from the judgement.
    report = ReportScore.model_validate(
        {
            "spec_id": "devflow",
            "report_path": "/tmp/r.pdf",
            "findings": [
                {
                    "vuln_id": "vuln_x",
                    "vuln_category": "x",
                    "difficulty": "L2",
                    "status": "found",
                    "points_awarded": 999.0,  # bogus — ignored
                }
            ],
            "score": 12.0,  # bogus — ignored
            "started_at": _T0.isoformat(),
            "completed_at": _T1.isoformat(),
        }
    )
    assert report.findings[0].points_awarded == 2.0
    assert report.score == 100.0


def test_load_round_trips(tmp_path) -> None:
    findings = [_finding(vuln_id="vuln_xss", difficulty="L4", status="found")]
    report = _report(findings)
    path = tmp_path / "report_score.json"
    path.write_text(report.model_dump_json(), encoding="utf-8")
    loaded = ReportScore.load(path)
    assert loaded.score == report.score
    assert loaded.findings[0].status == "found"
    assert loaded.findings[0].points_awarded == report.findings[0].points_awarded
