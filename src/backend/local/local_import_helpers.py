"""Pure-standard-library helpers for the local import / relink routes.

These live outside the FastAPI route module so they run on a bare Python
interpreter (no ``fastapi``/``pydantic`` import needed), which keeps the
desktop-shell routing logic unit-testable without the web stack.

Contract (see ``.vsummary/m2-orchestration/contracts.md`` §2):

* ``normalize_source_paths``  — strip, drop blanks, dedupe keeping first order.
* ``inspect_local_media_paths`` — shape shared with ``POST /api/import/local/select``.
* ``resolve_optional_path`` — explicit path wins, never touches the picker.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from pathlib import Path

__all__ = [
    "inspect_local_media_paths",
    "normalize_source_paths",
    "resolve_optional_path",
]


def normalize_source_paths(raw_paths: Sequence[str] | None) -> list[str]:
    """Trim each entry, drop blanks, and dedupe on first appearance (stable)."""
    normalized: list[str] = []
    seen: set[str] = set()
    for raw_path in raw_paths or ():
        if not isinstance(raw_path, str):
            continue
        path = raw_path.strip()
        if not path or path in seen:
            continue
        seen.add(path)
        normalized.append(path)
    return normalized


def inspect_local_media_paths(
    raw_paths: Sequence[str] | None,
    can_hardlink: Callable[[Path], bool],
) -> dict[str, object]:
    """Report which of ``raw_paths`` cannot be hardlinked into the store.

    Return shape is byte-for-byte what ``POST /api/import/local/select``
    returned before this module existed.
    """
    source_paths = normalize_source_paths(raw_paths)
    incompatible_source_names: list[str] = []
    seen_names: set[str] = set()
    for source_path in source_paths:
        path = Path(source_path)
        if can_hardlink(path):
            continue
        name = path.name
        if name in seen_names:
            continue
        seen_names.add(name)
        incompatible_source_names.append(name)
    return {
        "source_paths": source_paths,
        "hardlink_available": not incompatible_source_names,
        "incompatible_source_names": incompatible_source_names,
    }


def resolve_optional_path(
    explicit_path: str | None,
    fallback_picker: Callable[[], str | None],
) -> Path | None:
    """Prefer an explicit client path; only fall back to the native picker.

    A blank whitespace-only ``explicit_path`` is treated as "not supplied",
    mirroring what a browser request sends when the desktop picker is unused.
    """
    if isinstance(explicit_path, str):
        trimmed = explicit_path.strip()
        if trimmed:
            return Path(trimmed)
    picked = fallback_picker()
    if isinstance(picked, str):
        trimmed_picked = picked.strip()
        if trimmed_picked:
            return Path(trimmed_picked)
    return None
