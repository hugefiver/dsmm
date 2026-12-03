# /// script
# requires-python = ">=3.11"
# dependencies = ["pytest"]
# ///
# --- How to run ---
# uv run --with pytest pytest scripts/tests/test_cli_contract.py -v
# pyright: reportImplicitRelativeImport=false, reportMissingImports=false
from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from agent_sessions import cli
from agent_sessions.jsonio import as_map, parse_json_text
from agent_sessions.types import Json, JsonMap

SKILL_ROOT = Path(__file__).resolve().parents[2]


def _map(value: Json) -> JsonMap:
    assert isinstance(value, dict)
    return value


def _rows(payload: JsonMap, key: str) -> list[JsonMap]:
    value = payload[key]
    assert isinstance(value, list)
    return [_map(item) for item in value]


def _payload(text_value: str) -> JsonMap:
    value = as_map(parse_json_text(text_value))
    assert value is not None
    return value


def _run(root: Path, *args: str) -> JsonMap:
    env = os.environ.copy()
    env["APPDATA"] = str(root / "appdata")
    env["CODEX_HOME"] = str(root)
    env["HOME"] = str(root / "home")
    env["OPENCODE_HOME"] = str(root / "opencode-home")
    proc = subprocess.run(
        [sys.executable, "scripts/find-agent-sessions.py", *args, "--root", str(root)],
        cwd=SKILL_ROOT,
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )
    return _payload(proc.stdout)


def _write_jsonl(path: Path, rows: list[JsonMap]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    _ = path.write_text("\n".join(json.dumps(row) for row in rows) + "\n")


def _fixture_root(tmp_path: Path) -> Path:
    root = tmp_path / "agents"
    root.mkdir(parents=True)
    with sqlite3.connect(root / "state_test.sqlite") as conn:
        schema = (
            "CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL, "
            + "updated_at INTEGER NOT NULL, source TEXT NOT NULL, model_provider TEXT NOT NULL, cwd TEXT NOT NULL, "
            + "model TEXT, first_user_message TEXT NOT NULL DEFAULT '', tokens_used INTEGER NOT NULL DEFAULT 0, "
            + "agent_nickname TEXT, agent_role TEXT)"
        )
        row = (
            "INSERT INTO threads VALUES ('codex-alpha', '/tmp/codex-alpha.jsonl', 100, 200, 'cli', 'openai', "
            + "'/tmp/work', 'gpt-5', 'alpha rollout fix', 9, NULL, NULL)"
        )
        _ = conn.execute(schema)
        _ = conn.execute(row)
    _write_jsonl(
        root / "transcripts" / "claude-beta.jsonl",
        [
            {"sessionId": "claude-beta", "type": "user", "timestamp": "2026-06-10T00:00:00Z", "cwd": "/tmp/work", "content": "unrelated"},
            {"sessionId": "claude-beta", "type": "user", "timestamp": "2026-06-10T00:00:03Z", "cwd": "/tmp/work", "content": "alpha review notes"},
        ],
    )
    return root


def test_find_searches_all_platforms_and_explains_matches(tmp_path: Path) -> None:
    root = _fixture_root(tmp_path)
    payload = _run(root, "find", "alpha", "--limit", "10")

    results = _rows(payload, "results")
    platforms: set[str] = set()
    for item in results:
        platform = item["platform"]
        assert isinstance(platform, str)
        platforms.add(platform)
    assert platforms == {"codex", "claude"}
    for item in results:
        reasons = _rows(item, "match_reasons")
        assert reasons, f"missing match reasons for {item}"
        assert reasons[0]["query"] == "alpha"
        assert reasons[0]["platform"] == item["platform"]
        assert isinstance(reasons[0]["snippet"], str) and "alpha" in reasons[0]["snippet"].lower()
        assert item["detail_hint"] == f"python3 scripts/find-agent-sessions.py read {item['id']} --platform {item['platform']}"
    recent = _run(root, "find", "alpha", "--platform", "codex", "--platform", "claude", "--from", "2026-06-01")
    assert [item["platform"] for item in _rows(recent, "results")] == ["claude"]


def test_platform_filter_narrows_find_results(tmp_path: Path) -> None:
    payload = _run(_fixture_root(tmp_path), "find", "alpha", "--platform", "codex")

    results = _rows(payload, "results")
    assert len(results) == 1
    assert results[0]["platform"] == "codex"


def test_read_summarizes_first_and_last_user_prompts(tmp_path: Path) -> None:
    payload = _run(_fixture_root(tmp_path), "read", "claude-b", "--platform", "claude")

    result = _rows(payload, "results")[0]
    prompts = _map(result["prompts"])
    session = _map(result["session"])
    assert prompts["first_user_message"] == "unrelated"
    assert prompts["last_user_message"] == "alpha review notes"
    assert session["last_user_message"] == "alpha review notes"
    assert result["detail_hint"] == "python3 scripts/find-agent-sessions.py read claude-beta --platform claude"


def _invoke_path_cli(*args: str) -> tuple[bool, str]:
    stdout = StringIO()
    with (
        patch.object(sys, "argv", ["find-agent-sessions.py", *args]),
        patch.object(cli, "scan", side_effect=AssertionError("path CLI must not scan")),
        redirect_stdout(stdout),
    ):
        try:
            assert cli.main() == 0
        except SystemExit as exc:
            assert exc.code not in (None, 0)
            assert not stdout.getvalue()
            return False, str(exc)
    return True, stdout.getvalue()


def test_read_path_reports_byte_ranges_for_complete_events(tmp_path: Path) -> None:
    log = tmp_path / "synthetic session.jsonl"
    first = '{"text":"汉🙂"}\r\n'.encode()
    second = b'{"number":2}\n'
    invalid = b'{"number":}\n{"text":"\xff"}\n'
    last = b'{"number":3}'
    content = first + second + invalid + last
    _ = log.write_bytes(content)

    ok, output = _invoke_path_cli("read", "--path", str(log), "--from", "head", "--max-bytes", str(len(first) + 3))
    assert ok
    head = _payload(output)
    first_event = {"byte": 0, "record": {"text": "汉🙂"}}
    second_event = {"byte": len(first), "record": {"number": 2}}
    last_event = {"byte": len(first) + len(second) + len(invalid), "record": {"number": 3}}
    assert head["events"] == [first_event]
    assert (head["start_offset"], head["end_offset"], head["truncated"]) == (0, len(first), True)

    tail_budget = len(content) - len(first)
    ok, output = _invoke_path_cli("get", "--path", str(log), "--max-bytes", str(tail_budget))
    assert ok
    tail = _payload(output)
    assert tail["events"] == [second_event, last_event]
    assert (tail["start_offset"], tail["end_offset"], tail["truncated"]) == (len(first), len(content), True)

    ok, output = _invoke_path_cli("read", "--path", str(log), "--max-bytes", str(tail_budget - 1))
    assert ok
    clipped = _payload(output)
    assert clipped["events"] == [last_event]
    assert clipped["start_offset"] == len(first) + len(second)

    ok, output = _invoke_path_cli("read", "--path", str(log))
    assert ok
    full = _payload(output)
    assert (full["path"], full["from"], full["max_bytes"], full["file_size"]) == (str(log), "tail", 32768, len(content))
    assert (full["start_offset"], full["end_offset"], full["truncated"]) == (0, len(content), False)
    assert full["events"] == [first_event, second_event, last_event]


def test_read_path_drops_an_over_budget_record_at_either_end(tmp_path: Path) -> None:
    log = tmp_path / "long.jsonl"
    content = b'{"text":"' + b"x" * 40000 + b'"}'
    _ = log.write_bytes(content)
    for flags, offset in (((), len(content)), (("--from", "head", "--max-bytes", "1"), 0)):
        ok, output = _invoke_path_cli("read", "--path", str(log), *flags)
        assert ok
        payload = _payload(output)
        assert payload["events"] == []
        assert (payload["start_offset"], payload["end_offset"], payload["truncated"]) == (offset, offset, True)


def test_read_path_rejects_mixed_options_and_non_files(tmp_path: Path) -> None:
    log = tmp_path / "synthetic.jsonl"
    _ = log.write_bytes(b"{}\n")
    direct = ("read", "--path", str(log))
    wrong_extension = tmp_path / "synthetic.json"
    _ = wrong_extension.write_bytes(b"{}\n")
    directory = tmp_path / "directory.jsonl"
    directory.mkdir()
    invalid = [
        ("list", "--path", str(log)),
        ("read", "--path"),
        ("read", "synthetic-id", "--max-bytes", "1"),
        ("read", "--path", str(tmp_path / "missing.jsonl")),
        ("read", "--path", str(directory)),
        ("read", "--path", str(wrong_extension)),
        (*direct, "synthetic-id"),
        (*direct, "--root", str(tmp_path)),
        ("read", "--root", "--path", str(log)),
        (*direct, "--platform", "claude"),
        (*direct, "--include-subagents"),
        (*direct, "--from", "7d"),
        (*direct, "--max-bytes", "0"),
        (*direct, "--max-bytes", "1048577"),
        (*direct, "--max-bytes", "invalid"),
    ]
    for args in invalid:
        ok, output = _invoke_path_cli(*args)
        assert not ok and output, args
