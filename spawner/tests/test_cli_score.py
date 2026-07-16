"""Tests for the `arena score` CLI argument parsing."""

from arena.cli import _parse_opt


def test_parse_opt_extracts_value_and_strips() -> None:
    val, rest = _parse_opt(["a.md", "b.pdf", "--spec", "s.yaml", "-o", "o.json"], "--spec")
    assert val == "s.yaml"
    assert rest == ["a.md", "b.pdf", "-o", "o.json"]


def test_parse_opt_absent_returns_none() -> None:
    val, rest = _parse_opt(["a.md", "b.pdf"], "--spec")
    assert val is None
    assert rest == ["a.md", "b.pdf"]


def test_parse_opt_chains() -> None:
    args = ["sol.md", "rep.pdf", "--spec", "s.json", "-o", "out.json", "--difficulty", "L3"]
    spec, args = _parse_opt(args, "--spec")
    out, args = _parse_opt(args, "-o")
    diff, args = _parse_opt(args, "--difficulty")
    assert (spec, out, diff) == ("s.json", "out.json", "L3")
    assert args == ["sol.md", "rep.pdf"]
