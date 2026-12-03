from __future__ import annotations

import json
import os
from collections.abc import Iterator
from pathlib import Path
from stat import S_ISREG
from typing import TYPE_CHECKING

from .types import Json, JsonMap

if TYPE_CHECKING:
    def _loads(_text: str) -> Json: ...
else:
    def _loads(text_value: str) -> Json:
        return json.loads(text_value)


def as_map(value: Json | None) -> JsonMap | None:
    return value if isinstance(value, dict) else None


def text(value: Json | None) -> str | None:
    return value if isinstance(value, str) else None


def int_value(value: Json | None) -> int | None:
    return value if isinstance(value, int) else None


def parse_json_text(value: str) -> Json | None:
    try:
        return _loads(value)
    except json.JSONDecodeError:
        return None


def read_json(path: Path) -> Json | None:
    try:
        return parse_json_text(path.read_text(encoding="utf-8", errors="replace"))
    except OSError:
        return None


def iter_jsonl(path: Path) -> Iterator[JsonMap]:
    try:
        with path.open(encoding="utf-8", errors="replace") as handle:
            for line in handle:
                value = parse_json_text(line)
                if isinstance(value, dict):
                    yield value
    except OSError:
        return


def read_jsonl_window(path: Path, direction: str, max_bytes: int) -> JsonMap:
    if path.suffix.lower() != ".jsonl" or not path.is_file():
        raise ValueError(f"--path requires a regular .jsonl file: {path}")

    with path.open("rb", buffering=0) as handle:
        info = os.fstat(handle.fileno())
        if not S_ISREG(info.st_mode):
            raise ValueError(f"--path requires a regular .jsonl file: {path}")
        size = info.st_size
        start = max(0, size - max_bytes) if direction == "tail" else 0
        end = min(size, start + max_bytes)

        # One byte before a tail window distinguishes a line start from a cut line.
        if start:
            handle.seek(start - 1)
            at_line_start = handle.read(1) == b"\n"
        else:
            at_line_start = True
        data = handle.read(end - start)

    end = start + len(data)
    if not at_line_start:
        boundary = data.find(b"\n")
        skip = boundary + 1 if boundary != -1 else len(data)
        start += skip
        data = data[skip:]
    if end < size:
        data = data[:data.rfind(b"\n") + 1]
        end = start + len(data)

    events: list[Json] = []
    byte = start
    for line in data.split(b"\n"):
        line_start = byte
        byte += len(line) + 1
        try:
            record = parse_json_text(line.decode("utf-8"))
        except UnicodeDecodeError:
            continue
        if isinstance(record, dict):
            events.append({"byte": line_start, "record": record})
    return {
        "path": str(path),
        "from": direction,
        "max_bytes": max_bytes,
        "file_size": size,
        "start_offset": start,
        "end_offset": end,
        "truncated": start > 0 or end < size,
        "events": events,
    }


def dumps(value: JsonMap) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2)
