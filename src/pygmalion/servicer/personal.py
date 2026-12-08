"""个人真迹（高频字多变体补丁 + 手绘签名/标记）应用服务。"""

from __future__ import annotations

from ..personal import repository
from .public_errors import PublicError


def list_glyphs() -> dict:
    items = repository.list_glyphs()
    unique_chars = len({item["char"] for item in items})
    return {
        "glyphs": items,
        "unique_chars": unique_chars,
        "total_variants": len(items),
    }


def save_glyph(char: str, strokes: list[list[list[float]]]) -> dict:
    try:
        return repository.save_glyph(char, strokes)
    except ValueError as exc:
        raise PublicError(422, "invalid_glyph", str(exc)) from exc


def delete_glyph(identifier: str) -> dict:
    if not repository.delete_glyph(identifier):
        raise PublicError(404, "not_found", "未找到该个人字形变体")
    return {"id": identifier, "deleted": True}


def list_stamps() -> dict:
    return {"stamps": repository.list_stamps()}


def save_stamp(
    name: str,
    kind: str,
    strokes: list[list[list[float]]],
    width_mm: float,
    aspect_ratio: float,
) -> dict:
    try:
        return repository.save_stamp(name, kind, strokes, width_mm, aspect_ratio)
    except ValueError as exc:
        raise PublicError(422, "invalid_stamp", str(exc)) from exc


def delete_stamp(identifier: str) -> dict:
    if not repository.delete_stamp(identifier):
        raise PublicError(404, "not_found", "未找到该签名或标记")
    return {"id": identifier, "deleted": True}
