"""Tests for SDK session-resume support: the transcript-path encoding the SDK
uses, the existence guard that decides resume-vs-cold, and session-id capture."""

from types import SimpleNamespace

from arena.agent import result_session_id, session_exists, session_transcript_path


def test_transcript_path_encodes_cwd_like_the_sdk(monkeypatch, tmp_path):
    # <config>/projects/<cwd with every non-alphanumeric char -> '-'>/<id>.jsonl
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    path = session_transcript_path("sid-123", "/Users/me/proj")
    assert path == tmp_path / "projects" / "-Users-me-proj" / "sid-123.jsonl"


def test_transcript_path_defaults_to_home_claude(monkeypatch, tmp_path):
    monkeypatch.delenv("CLAUDE_CONFIG_DIR", raising=False)
    monkeypatch.setattr("arena.agent.Path.home", classmethod(lambda cls: tmp_path))
    path = session_transcript_path("sid", "/a/b")
    assert path == tmp_path / ".claude" / "projects" / "-a-b" / "sid.jsonl"


def test_session_exists_tracks_the_transcript_file(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    cwd = tmp_path / "run"
    cwd.mkdir()
    assert session_exists(None, cwd) is False  # no id
    assert session_exists("sid", cwd) is False  # id but no transcript yet
    transcript = session_transcript_path("sid", cwd)
    transcript.parent.mkdir(parents=True)
    transcript.write_text("{}")
    assert session_exists("sid", cwd) is True  # transcript present → resumable


def test_session_exists_rejects_oversized_transcript(monkeypatch, tmp_path):
    monkeypatch.setenv("CLAUDE_CONFIG_DIR", str(tmp_path))
    cwd = tmp_path / "run"
    cwd.mkdir()
    transcript = session_transcript_path("sid", cwd)
    transcript.parent.mkdir(parents=True)
    transcript.write_text("x" * 12)

    assert session_exists("sid", cwd, max_bytes=12) is True
    assert session_exists("sid", cwd, max_bytes=11) is False


def test_result_session_id_reads_the_field():
    assert result_session_id(SimpleNamespace(session_id="abc")) == "abc"
    assert result_session_id(None) is None
