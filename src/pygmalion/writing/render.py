from __future__ import annotations

from ..fonts.sources import CompositeSource, Polyline
from .handwriting import (
    JitterConfig,
    WristState,
    jitter_glyph,
    make_rng,
    make_wrist_state,
    step_wrist,
)
from .models import ROLE_SEAL, PlacedGlyph, Stroke


def render_glyphs(
    placed: list[PlacedGlyph],
    source: CompositeSource,
    jitter: JitterConfig | None = None,
    *,
    bounds: tuple[float, float, float, float] | None = None,
) -> tuple[list[Stroke], list[str]]:
    """
    把排好版的字渲染成笔画。

    返回 (笔画列表, 缺失字符列表)。缺失字符不静默吞掉 —— 界面必须告诉用户
    "这几个字写不出来"，否则用户会拿到一张缺字的纸却不知道为什么。

    抖动的随机种子对每个字独立：用字在页面上的格子位置做种子的一部分，
    这样同一个字在不同位置有不同的抖动，而在同一位置永远是同一份抖动
    （重印能得到一致的笔迹）。
    """
    strokes: list[Stroke] = []
    missing_set: dict[str, None] = {}
    source.prepare_chars("".join(g.char for g in placed))
    wrist_by_row: dict[int, tuple[WristState, object]] = {}

    for i, g in enumerate(placed):
        if g.char.isspace():
            continue

        if not source.supports(g.char):
            missing_set.setdefault(g.char, None)
            continue

        # 位置稳定种子：同时用于多变体个人真迹轮换和手写动力学扰动
        glyph_seed = (
            ((jitter.seed if jitter else 0) or 0) * 1000003
            + int(g.cx * 10) * 7919
            + int(g.cy * 10) * 101
            + i * 31
        )
        rng = make_rng(glyph_seed)
        if hasattr(source, "strokes_for"):
            base = source.strokes_for(g.char, rng)
        else:
            base = source.strokes(g.char)
        if not base:
            continue

        # 缩放并平移到字格中心
        scaled: list[Polyline] = [
            [(x * g.size * g.scale_x + g.cx, y * g.size + g.cy) for x, y in pl]
            for pl in base
        ]

        # 印章边框要四边闭合，不做逐字手写抖动。
        if jitter and jitter.enabled and g.role != ROLE_SEAL:
            wrist_dy, wrist_angle, relax = 0.0, 0.0, 1.0
            if jitter.line_drift > 0.0:
                if g.row_index not in wrist_by_row:
                    row_rng = make_rng(
                        ((jitter.seed or 0) + 17) * 999983
                        + g.row_index * 104729
                        + int(g.cy * 10) * 131
                    )
                    wrist_by_row[g.row_index] = (
                        make_wrist_state(row_rng, jitter, g.size),
                        row_rng,
                    )
                w_state, w_rng = wrist_by_row[g.row_index]
                wrist_dy, wrist_angle, relax = step_wrist(
                    w_state, w_rng, jitter, g.col_index, g.size
                )
            scaled = jitter_glyph(
                scaled,
                jitter,
                rng,
                origin=(g.cx, g.cy),
                font_size_mm=g.size,
                wrist_dy=wrist_dy,
                wrist_angle_rad=wrist_angle,
                relax=relax,
                bounds=bounds,
            )

        for pl in scaled:
            strokes.append(Stroke(points=pl, role=g.role))

    return strokes, list(missing_set)
