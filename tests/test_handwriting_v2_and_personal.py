"""真手写动力学 v2 与个人真迹采集板测试。"""

from __future__ import annotations

from itertools import pairwise
import random
from pathlib import Path

from fastapi.testclient import TestClient
from pygmalion.api.app import create_app
from pygmalion.fonts.sources import PersonalGlyphSource
from pygmalion.personal import repository as personal_repo
from pygmalion.schemas.canvas import (
    CanvasDocument,
    HandwritingStyle,
    TextBox,
    Vector,
)
from pygmalion.writing.canvas import prepare_canvas, text_layout
from pygmalion.writing.handwriting import (
    JitterConfig,
    apply_transform,
    make_transform,
    make_wrist_state,
    step_wrist,
    synthesize_ligatures,
)


def test_handwriting_slant_and_ligature_mechanics():
    # 正倾斜角（右倾）：上方点 (y < 0) 应向右移 (x 增大)，下方点 (y > 0) 向左移
    cfg = JitterConfig(
        enabled=True,
        scale_jitter=0.0,
        pos_jitter_mm=0.0,
        baseline_jitter_mm=0.0,
        rotate_deg=0.0,
        slant_deg=10.0,
        line_drift=0.0,
    )
    tr = make_transform(random.Random(1), cfg)
    pts = apply_transform([(0.0, -0.5), (0.0, 0.5)], tr)
    assert pts[0][0] > 0.05
    assert pts[1][0] < -0.05

    # 连续两笔首尾距离很近时，ligature_rate=1.0 应触发牵丝合并为 1 笔，而 0.0 保持 2 笔
    close_strokes = [
        [(-2.0, -1.0), (0.0, 0.0)],
        [(0.6, 0.2), (2.5, 1.0)],
    ]
    kept = synthesize_ligatures(close_strokes, random.Random(7), 0.0, 10.0)
    assert len(kept) == 2
    merged = synthesize_ligatures(close_strokes, random.Random(7), 1.0, 10.0)
    assert len(merged) == 1
    assert len(merged[0]) > 4

    # 距离很远的两笔即使 ligature_rate=1.0 也不应乱连
    far_strokes = [
        [(-4.0, -4.0), (-3.0, -3.0)],
        [(3.0, 3.0), (4.0, 4.0)],
    ]
    unmerged = synthesize_ligatures(far_strokes, random.Random(7), 1.0, 10.0)
    assert len(unmerged) == 2


def test_wrist_drift_is_correlated_along_row():
    cfg = JitterConfig(enabled=True, line_drift=1.2)
    rng = random.Random(42)
    wrist = make_wrist_state(rng, cfg, font_size_mm=10.0)
    ys = []
    for idx in range(12):
        step_wrist(wrist, rng, cfg, col_index=idx, font_size_mm=10.0)
        ys.append(wrist.dy_mm)
    assert any(abs(y) > 0.05 for y in ys)
    # AR(1) 相邻差分应平滑，不应大幅突变
    diffs = [abs(b - a) for a, b in pairwise(ys)]
    assert max(diffs) < 1.2


def test_handwriting_v2_compactness_seed_and_bounds_safety(isolated_runtime):
    personal_repo.initialize()
    # 录入一个明显很窄的竖线个人字形“甲”，验证 compactness 变宽字距生效
    personal_repo.save_glyph("甲", [[[0.5, 0.15], [0.5, 0.85]]])

    base_box = TextBox(
        id="t1",
        x_mm=20,
        y_mm=30,
        width_mm=120,
        height_mm=50,
        text="甲甲甲甲",
        font_size_mm=10,
        char_gap_mm=2,
        handwriting=HandwritingStyle(
            enabled=True,
            compactness=0.0,
            use_personal_glyphs=True,
            seed=11,
        ),
    )
    compact_box = base_box.model_copy(
        update={
            "handwriting": base_box.handwriting.model_copy(
                update={"compactness": 0.9}
            )
        }
    )
    src = PersonalGlyphSource(personal_repo.glyph_map())
    g_mono, _, _ = text_layout(base_box.text, 20, 30, 120, 50, base_box, source=src)
    g_comp, _, _ = text_layout(compact_box.text, 20, 30, 120, 50, compact_box, source=src)
    # 紧凑字距下，最后一个窄字的 x 坐标应明显更靠左
    assert g_comp[-1].cx < g_mono[-1].cx - 3.0

    # 同一 seed 可复现，不同 seed 笔迹不同，且强抖动下仍不触发假溢出
    strong_hw = HandwritingStyle(
        enabled=True,
        preset="casual",
        intensity=1.8,
        compactness=0.6,
        line_drift=1.4,
        ligature_rate=0.7,
        slant_deg=8.0,
        seed=101,
    )
    box_a = TextBox(
        id="hw",
        x_mm=20,
        y_mm=30,
        width_mm=90,
        height_mm=40,
        text="空山新雨后，天气晚来秋。",
        handwriting=strong_hw,
    )
    p1, ov1 = prepare_canvas(CanvasDocument(elements=[box_a]))
    p2, ov2 = prepare_canvas(CanvasDocument(elements=[box_a]))
    p3, ov3 = prepare_canvas(
        CanvasDocument(
            elements=[
                box_a.model_copy(
                    update={"handwriting": strong_hw.model_copy(update={"seed": 202})}
                )
            ]
        )
    )
    assert not ov1 and not ov2 and not ov3
    assert p1.can_print and p3.can_print
    assert p1.gcode == p2.gcode
    assert p1.gcode != p3.gcode


def test_personal_glyph_and_stamp_rest_apis_and_multivariant_fallback(isolated_runtime):
    app = create_app(Path("/does-not-exist"), dry_run=True, serve_frontend=False)
    with TestClient(app) as client:
        # 1. 为同一个字录制 2 个明显不同的个人真迹变体
        r1 = client.post(
            "/api/v1/personal/glyphs",
            json={
                "char": "甲",
                "strokes": [[(0.15, 0.2), (0.85, 0.2)]],
            },
        )
        assert r1.status_code == 201, r1.text
        g1 = r1.json()
        r2 = client.post(
            "/api/v1/personal/glyphs",
            json={
                "char": "甲",
                "strokes": [
                    [(0.2, 0.15), (0.2, 0.85)],
                    [(0.8, 0.15), (0.8, 0.85)],
                ],
            },
        )
        assert r2.status_code == 201, r2.text

        listed = client.get("/api/v1/personal/glyphs")
        assert listed.status_code == 200
        body = listed.json()
        assert body["unique_chars"] == 1
        assert body["total_variants"] == 2

        # 2. 开启 use_personal_glyphs 时，“甲”使用个人真迹，“乙”自动回退基础字库
        doc_personal = CanvasDocument(
            elements=[
                TextBox(
                    id="p",
                    text="甲甲甲甲乙",
                    handwriting=HandwritingStyle(
                        enabled=False,
                        use_personal_glyphs=True,
                        seed=5,
                    ),
                )
            ]
        )
        doc_base = CanvasDocument(
            elements=[
                TextBox(
                    id="p",
                    text="甲甲甲甲乙",
                    handwriting=HandwritingStyle(
                        enabled=False,
                        use_personal_glyphs=False,
                        seed=5,
                    ),
                )
            ]
        )
        prep_p, ov_p = prepare_canvas(doc_personal)
        prep_b, ov_b = prepare_canvas(doc_base)
        assert not ov_p and not ov_b
        assert not prep_p.missing
        # 个人真迹中变体 2 有两笔，因此总笔画数应与基础单笔字库不同
        assert prep_p.gcode != prep_b.gcode

        # 3. 删除一个变体
        del_r = client.delete(f"/api/v1/personal/glyphs/{g1['id']}")
        assert del_r.status_code == 200
        assert client.get("/api/v1/personal/glyphs").json()["total_variants"] == 1

        # 4. 创建签名并作为 Vector 插入画布通过 /api/v1/plans 校验
        sr = client.post(
            "/api/v1/personal/stamps",
            json={
                "name": "测试落款",
                "kind": "signature",
                "width_mm": 40,
                "aspect_ratio": 2.6,
                "strokes": [
                    [(0.1, 0.5), (0.4, 0.3), (0.7, 0.6), (0.9, 0.4)],
                    [(0.2, 0.75), (0.8, 0.7)],
                ],
            },
        )
        assert sr.status_code == 201, sr.text
        stamp = sr.json()
        assert stamp["width_mm"] == 40
        assert stamp["height_mm"] > 0
        assert len(stamp["paths"]) == 2

        stamps_list = client.get("/api/v1/personal/stamps").json()
        assert len(stamps_list["stamps"]) == 1

        plan_doc = CanvasDocument(
            elements=[
                Vector(
                    id="sig-1",
                    name=stamp["name"],
                    x_mm=120,
                    y_mm=220,
                    width_mm=stamp["width_mm"],
                    height_mm=stamp["height_mm"],
                    paths=stamp["paths"],
                    lock_aspect=True,
                )
            ]
        )
        plan_res = client.post("/api/v1/plans", json=plan_doc.model_dump(mode="json"))
        assert plan_res.status_code == 201, plan_res.text
        plan_data = plan_res.json()
        assert plan_data["status"] == "ready"
        assert plan_data["strokes"] >= 2

        del_s = client.delete(f"/api/v1/personal/stamps/{stamp['id']}")
        assert del_s.status_code == 200
        assert client.get("/api/v1/personal/stamps").json()["stamps"] == []
