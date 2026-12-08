"""个人真迹（高频字多变体补丁 + 签名/手绘标记）的 SQLite 持久化层。"""

from __future__ import annotations

import json
import math
import sqlite3
import uuid
from datetime import UTC, datetime

from ..storage import connect

Point = tuple[float, float]
Polyline = list[Point]

SCHEMA = """
CREATE TABLE IF NOT EXISTS personal_glyphs (
    id TEXT PRIMARY KEY,
    char TEXT NOT NULL,
    strokes TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_personal_glyphs_char ON personal_glyphs(char);

CREATE TABLE IF NOT EXISTS personal_stamps (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'signature',
    width_mm REAL NOT NULL,
    height_mm REAL NOT NULL,
    paths TEXT NOT NULL,
    created_at TEXT NOT NULL
);
"""


def _now() -> str:
    return datetime.now(UTC).isoformat()


def initialize() -> None:
    with connect() as conn:
        conn.executescript(SCHEMA)


def _rdp(points: Polyline, tol: float) -> Polyline:
    if len(points) <= 2:
        return list(points)
    x0, y0 = points[0]
    x1, y1 = points[-1]
    dx, dy = x1 - x0, y1 - y0
    denom = math.hypot(dx, dy)
    max_d = -1.0
    max_i = 0
    for i in range(1, len(points) - 1):
        px, py = points[i]
        if denom <= 1e-9:
            d = math.hypot(px - x0, py - y0)
        else:
            d = abs(dy * px - dx * py + x1 * y0 - y1 * x0) / denom
        if d > max_d:
            max_d = d
            max_i = i
    if max_d > tol:
        left = _rdp(points[: max_i + 1], tol)
        right = _rdp(points[max_i:], tol)
        return left[:-1] + right
    return [points[0], points[-1]]


def _clean_strokes(raw_strokes: list[list[list[float]]], tol: float) -> list[Polyline]:
    cleaned: list[Polyline] = []
    for raw in raw_strokes:
        pts: Polyline = []
        for pt in raw:
            if len(pt) != 2:
                continue
            x, y = float(pt[0]), float(pt[1])
            if not (math.isfinite(x) and math.isfinite(y)):
                continue
            x = max(0.0, min(1.0, x))
            y = max(0.0, min(1.0, y))
            if not pts or math.hypot(x - pts[-1][0], y - pts[-1][1]) >= 1e-4:
                pts.append((x, y))
        if len(pts) == 1:
            # 保留单点落笔（如点画/句号）为微小可见短段
            x, y = pts[0]
            pts = [(x, y), (min(1.0, x + 0.004), min(1.0, y + 0.004))]
        if len(pts) >= 2:
            simplified = _rdp(pts, tol)
            cleaned.append(simplified)
    return cleaned


def normalize_glyph_strokes(raw_strokes: list[list[list[float]]]) -> list[Polyline]:
    """
    将米字格 [0,1]×[0,1] 采集轨迹归一化到 em 字格坐标 [-0.5, 0.5]（格心为原点）。

    水平方向按墨迹居中（配合变宽紧凑排版），垂直方向优先保留用户在米字格里的自然基线位置；
    若墨迹超出 [-0.47, 0.47] 才温和回移/等比缩放，避免压线或撑爆字格。
    """
    strokes = _clean_strokes(raw_strokes, tol=0.0035)
    if not strokes:
        raise ValueError("请至少书写一笔有效笔画")
    pts = [p for pl in strokes for p in pl]
    min_x = min(p[0] for p in pts)
    max_x = max(p[0] for p in pts)
    min_y = min(p[1] for p in pts)
    max_y = max(p[1] for p in pts)

    cx = (min_x + max_x) / 2.0
    # 垂直方向保留在米字格中的自然位置，仅在贴边溢出时收回到 [-0.47, 0.47]
    cy = 0.5
    if max_y - min_y <= 0.94:
        if min_y - cy < -0.47:
            cy = min_y + 0.47
        elif max_y - cy > 0.47:
            cy = max_y - 0.47
    else:
        cy = (min_y + max_y) / 2.0

    extent = max(max_x - min_x, max_y - min_y)
    scale = 0.92 / extent if extent > 0.94 else 1.0

    return [
        [
            (round((x - cx) * scale, 4), round((y - cy) * scale, 4))
            for x, y in pl
        ]
        for pl in strokes
    ]


def normalize_stamp_paths(
    raw_strokes: list[list[list[float]]],
    width_mm: float,
    aspect_ratio: float = 1.0,
) -> tuple[list[str], float, float]:
    """
    将签名/手绘标记轨迹紧裁剪为 [0,1]×[0,1] SVG 路径，返回 (paths, width_mm, height_mm)。

    aspect_ratio 为采集画板的宽高比 (canvas_width / canvas_height)，用于还原真实物理长宽比。
    """
    strokes = _clean_strokes(raw_strokes, tol=0.002)
    if not strokes:
        raise ValueError("请先在画板中书写签名或标记")
    aspect = max(0.2, min(10.0, float(aspect_ratio)))
    # 先转到等比例画板空间，保证宽画板里手写不发生横竖拉伸
    scaled = [[(x * aspect, y) for x, y in pl] for pl in strokes]
    pts = [p for pl in scaled for p in pl]
    x0 = min(p[0] for p in pts)
    x1 = max(p[0] for p in pts)
    y0 = min(p[1] for p in pts)
    y1 = max(p[1] for p in pts)
    span_x = max(x1 - x0, 1e-4)
    span_y = max(y1 - y0, 1e-4)

    target_w = max(5.0, min(180.0, float(width_mm)))
    # 极端扁平（例如一条直线下划线）时保留至少 3mm 高度外框，避免 0 高度
    raw_h = target_w * (span_y / span_x)
    target_h = max(3.0, min(180.0, round(raw_h, 2)))
    if raw_h < 3.0:
        # 扁平图形垂直居中放进 3mm 外框
        pad_y = (span_x * (target_h / target_w) - span_y) / 2.0
        y0 -= pad_y
        span_y = span_x * (target_h / target_w)

    paths: list[str] = []
    for pl in scaled:
        cmds = []
        for idx, (px, py) in enumerate(pl):
            nx = max(0.0, min(1.0, (px - x0) / span_x))
            ny = max(0.0, min(1.0, (py - y0) / span_y))
            prefix = "M" if idx == 0 else "L"
            cmds.append(f"{prefix} {nx:.4f},{ny:.4f}")
        paths.append(" ".join(cmds))
    return paths, round(target_w, 2), round(target_h, 2)


def save_glyph(char: str, raw_strokes: list[list[list[float]]]) -> dict:
    if len(char) != 1 or char.isspace():
        raise ValueError("字符必须是单个非空白字符")
    strokes = normalize_glyph_strokes(raw_strokes)
    strokes_json = [[[x, y] for x, y in pl] for pl in strokes]
    identifier = "pg_" + uuid.uuid4().hex[:16]
    timestamp = _now()
    initialize()
    with connect() as conn:
        conn.execute(
            "INSERT INTO personal_glyphs(id, char, strokes, created_at) VALUES(?,?,?,?)",
            (identifier, char, json.dumps(strokes_json, ensure_ascii=False), timestamp),
        )
    return {
        "id": identifier,
        "char": char,
        "strokes": strokes_json,
        "created_at": timestamp,
    }


def list_glyphs() -> list[dict]:
    initialize()
    with connect() as conn:
        rows = conn.execute(
            "SELECT id, char, strokes, created_at FROM personal_glyphs ORDER BY created_at DESC"
        ).fetchall()
    return [
        {
            "id": row["id"],
            "char": row["char"],
            "strokes": json.loads(row["strokes"]),
            "created_at": row["created_at"],
        }
        for row in rows
    ]


def delete_glyph(identifier: str) -> bool:
    initialize()
    with connect() as conn:
        res = conn.execute("DELETE FROM personal_glyphs WHERE id=?", (identifier,))
        return res.rowcount > 0


def glyph_map() -> dict[str, list[list[Polyline]]]:
    """按字符聚合全部变体：char -> [variant_0_strokes, variant_1_strokes, ...]。"""
    try:
        initialize()
        with connect() as conn:
            rows = conn.execute(
                "SELECT char, strokes FROM personal_glyphs ORDER BY created_at ASC"
            ).fetchall()
    except (sqlite3.Error, OSError):
        return {}
    grouped: dict[str, list[list[Polyline]]] = {}
    for row in rows:
        raw = json.loads(row["strokes"])
        polys = [[(float(x), float(y)) for x, y in pl] for pl in raw if len(pl) >= 2]
        if polys:
            grouped.setdefault(row["char"], []).append(polys)
    return grouped


def save_stamp(
    name: str,
    kind: str,
    raw_strokes: list[list[list[float]]],
    width_mm: float = 35.0,
    aspect_ratio: float = 2.5,
) -> dict:
    clean_name = name.strip()
    if not clean_name:
        raise ValueError("名称不能为空")
    if kind not in ("signature", "doodle"):
        raise ValueError("类型仅支持 signature 或 doodle")
    paths, w_mm, h_mm = normalize_stamp_paths(raw_strokes, width_mm, aspect_ratio)
    identifier = "st_" + uuid.uuid4().hex[:16]
    timestamp = _now()
    initialize()
    with connect() as conn:
        conn.execute(
            "INSERT INTO personal_stamps(id, name, kind, width_mm, height_mm, paths, created_at) VALUES(?,?,?,?,?,?,?)",
            (
                identifier,
                clean_name,
                kind,
                w_mm,
                h_mm,
                json.dumps(paths, ensure_ascii=False),
                timestamp,
            ),
        )
    return {
        "id": identifier,
        "name": clean_name,
        "kind": kind,
        "width_mm": w_mm,
        "height_mm": h_mm,
        "paths": paths,
        "created_at": timestamp,
    }


def list_stamps() -> list[dict]:
    initialize()
    with connect() as conn:
        rows = conn.execute(
            "SELECT id, name, kind, width_mm, height_mm, paths, created_at FROM personal_stamps ORDER BY created_at DESC"
        ).fetchall()
    return [
        {
            "id": row["id"],
            "name": row["name"],
            "kind": row["kind"],
            "width_mm": float(row["width_mm"]),
            "height_mm": float(row["height_mm"]),
            "paths": json.loads(row["paths"]),
            "created_at": row["created_at"],
        }
        for row in rows
    ]


def delete_stamp(identifier: str) -> bool:
    initialize()
    with connect() as conn:
        res = conn.execute("DELETE FROM personal_stamps WHERE id=?", (identifier,))
        return res.rowcount > 0
