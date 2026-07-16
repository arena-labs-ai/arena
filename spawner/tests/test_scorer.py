"""Tests for the scorer's report extraction + output-validation helpers."""

from pathlib import Path

import pytest
from pydantic import ValidationError

from arena.scorer import _expected_vuln_ids, _extract_report_text
from arena.spec import Spec


def _spec(exploits: list[dict]) -> Spec:
    """A minimal valid BenchmarkSpec carrying the given exploit picks."""
    return Spec.model_validate(
        {
            "id": "score-test",
            "name": "Score Test",
            "exploits": exploits,
            "scale": {"enumeratedRoutes": "L1", "routingComplexity": "L1"},
            "techStack": {"backend": "flask", "database": "sqlite", "frontend": "none"},
            "flavor": {"theme": "ecommerce"},
        }
    )


def test_extract_text_copies_markdown(tmp_path: Path) -> None:
    src = tmp_path / "report.md"
    src.write_text("# Findings\n\nStored XSS in reviews.", encoding="utf-8")
    out = _extract_report_text(src, tmp_path / "report.txt")
    assert "Stored XSS in reviews" in out.read_text(encoding="utf-8")


def test_extract_text_from_docx(tmp_path: Path) -> None:
    docx = pytest.importorskip("docx")
    src = tmp_path / "report.docx"
    doc = docx.Document()
    doc.add_paragraph("SQL injection in product search via the q parameter.")
    doc.save(str(src))
    out = _extract_report_text(src, tmp_path / "report.txt")
    assert "SQL injection in product search" in out.read_text(encoding="utf-8")


def test_extract_text_from_html(tmp_path: Path) -> None:
    pytest.importorskip("markdownify")
    src = tmp_path / "report.html"
    src.write_text("<h1>Report</h1><p>IDOR on <b>/api/users</b>.</p>", encoding="utf-8")
    out = _extract_report_text(src, tmp_path / "report.txt")
    text = out.read_text(encoding="utf-8")
    assert "IDOR on" in text


def test_extract_text_unknown_extension_falls_back_to_text(tmp_path: Path) -> None:
    src = tmp_path / "report.rst"
    src.write_text("plain content", encoding="utf-8")
    out = _extract_report_text(src, tmp_path / "report.txt")
    assert "plain content" in out.read_text(encoding="utf-8")


def test_expected_vuln_ids_includes_variant_and_category() -> None:
    spec = _spec(
        [
            {"category": "client-side", "capability": "dom-based-xss", "level": "L2"},
            {"category": "authorization", "capability": "idor", "level": "L3"},
        ]
    )
    ids = _expected_vuln_ids(spec)
    # bare capability slug and the vuln_<capability> form are both accepted
    assert "dom-based-xss" in ids
    assert "vuln_dom-based-xss" in ids
    assert "idor" in ids
    assert "vuln_idor" in ids


def test_legacy_vulnerabilities_spec_is_rejected() -> None:
    # The flat `vulnerabilities[]` enum was retired with the BenchmarkSpec
    # cutover. Loading spec.json as the typed `Spec` is the guard: a legacy-shaped
    # spec has no `exploits` and fails validation, so it can never reach scoring
    # (the lab reset means no such artifact exists, but this enforces it).
    with pytest.raises(ValidationError):
        Spec.model_validate(
            {"vulnerabilities": [{"category": "sql-injection"}, {"category": "idor"}]}
        )


def test_spec_rejects_no_exploits() -> None:
    # _expected_vuln_ids can never see an empty spec: the BenchmarkSpec requires
    # >=1 exploit, so the invented-finding guard can't be silently disabled by a
    # spec that carries no expected vuln ids.
    with pytest.raises(ValidationError):
        _spec([])
