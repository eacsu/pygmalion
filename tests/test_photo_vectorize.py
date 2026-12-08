"""一拍即画（实拍/图片矢量化）引擎与 REST API 测试。"""

from __future__ import annotations

import base64
from pathlib import Path

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient
from pygmalion.api.app import create_app
from pygmalion.drawing.photo import vectorize_photo
from pygmalion.schemas.canvas import CanvasDocument


def _to_data_url(img: np.ndarray) -> str:
    ok, buf = cv2.imencode(".png", img)
    assert ok
    b64 = base64.b64encode(buf.tobytes()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _make_shaded_sketch() -> np.ndarray:
    """生成带台灯明暗梯度的白纸黑线简笔画（太阳 + 小房子）。"""
    h, w = 360, 480
    # 模拟从左上亮(245)到右下暗(155)的不均匀照明背景
    gx = np.linspace(0, 1, w, dtype=np.float32)[None, :]
    gy = np.linspace(0, 1, h, dtype=np.float32)[:, None]
    bg = np.clip(248.0 - 55.0 * gx - 40.0 * gy, 140, 250).astype(np.uint8)
    img = cv2.cvtColor(bg, cv2.COLOR_GRAY2BGR)
    # 画一个粗黑线屋顶和门框
    cv2.line(img, (120, 160), (240, 70), (20, 20, 20), 6)
    cv2.line(img, (240, 70), (360, 160), (20, 20, 20), 6)
    cv2.rectangle(img, (145, 160), (335, 300), (20, 20, 20), 6)
    cv2.circle(img, (390, 90), 28, (25, 25, 25), 5)
    return img


def _make_shaded_object() -> np.ndarray:
    """生成深色桌面上的浅色圆形物体，测试 contour 与 invert。"""
    img = np.full((320, 400, 3), 235, dtype=np.uint8)
    cv2.circle(img, (200, 160), 90, (70, 110, 160), -1)
    cv2.rectangle(img, (160, 120), (240, 200), (220, 220, 220), -1)
    return img


def test_vectorize_sketch_contour_and_silhouette_modes():
    sketch_url = _to_data_url(_make_shaded_sketch())
    res_sketch = vectorize_photo(
        sketch_url, mode="sketch", detail=0.55, simplify=0.35, min_length=0.2, width_mm=100.0
    )
    assert res_sketch["draw_mode"] == "outline"
    assert res_sketch["width_mm"] == 100.0
    assert 30.0 <= res_sketch["height_mm"] <= 140.0
    # 单线骨架提取后笔画数应合理精简，不会炸成几百碎段
    assert 1 <= res_sketch["stroke_count"] <= 30

    obj_url = _to_data_url(_make_shaded_object())
    res_contour = vectorize_photo(obj_url, mode="contour", detail=0.6, width_mm=80.0)
    assert res_contour["draw_mode"] == "outline"
    assert res_contour["stroke_count"] >= 2

    res_sil = vectorize_photo(obj_url, mode="silhouette", detail=0.5, width_mm=80.0)
    assert res_sil["draw_mode"] == "solid"
    assert len(res_sil["fill_rules"]) == len(res_sil["paths"])
    assert all(r == "evenodd" for r in res_sil["fill_rules"])


def test_blank_image_raises_clear_error():
    blank = np.full((200, 200, 3), 245, dtype=np.uint8)
    with pytest.raises(ValueError, match="未检测到清晰线条"):
        vectorize_photo(_to_data_url(blank), mode="sketch")


def test_photo_import_endpoint_integrates_with_plans(isolated_runtime):
    app = create_app(Path("/does-not-exist"), dry_run=True, serve_frontend=False)
    with TestClient(app) as client:
        sketch_url = _to_data_url(_make_shaded_sketch())
        resp = client.post(
            "/api/v1/imports/photo",
            json={
                "image_data_url": sketch_url,
                "name": "桌面简笔画",
                "mode": "sketch",
                "detail": 0.55,
                "simplify": 0.35,
                "min_length": 0.25,
                "width_mm": 85.0,
            },
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["stroke_count"] >= 1
        elem = body["element"]
        assert elem["type"] == "vector"
        assert elem["name"] == "桌面简笔画"

        # 直接放入 CanvasDocument 生成执行计划，验证写字机管线 100% 兼容
        doc = CanvasDocument(elements=[{**elem, "x_mm": 30.0, "y_mm": 40.0}])
        plan = client.post("/api/v1/plans", json=doc.model_dump(mode="json"))
        assert plan.status_code == 201, plan.text
        plan_body = plan.json()
        assert plan_body["status"] == "ready"
        assert plan_body["strokes"] >= 1

        # 无效图片返回 422 可操作错误
        bad = client.post(
            "/api/v1/imports/photo",
            json={"image_data_url": "data:image/png;base64,not_valid_base64!!!"},
        )
        assert bad.status_code == 422
