"""实拍照片/纸稿矢量化引擎（一拍即画）。

支持三种常见实拍模式：
1. sketch     — 白纸黑线/手绘简笔画：去阴影均衡 + 自适应阈值 + Zhang-Suen 单线骨架提取 + 断线拼接
2. contour    — 实物/摆件/照片：保边双边滤波 + Canny 轮廓提取 + 碎边过滤 + 路径简化
3. silhouette — 剪影/黑白徽章：外轮廓与镂空内轮廓提取 + evenodd 填充规则（支持写字机实心涂黑）
"""

from __future__ import annotations

import base64
import math
import re
from typing import Literal

import cv2
import numpy as np

Point = tuple[float, float]
Polyline = list[Point]

MAX_DECODED_BYTES = 8 * 1024 * 1024
MAX_WORK_DIM = 720
MAX_PATHS = 800
_DATA_URL_RE = re.compile(r"^data:image/[a-zA-Z0-9.+-]+;base64,(.+)$", re.DOTALL)


def decode_image(image_data_url: str) -> np.ndarray:
    """解码 base64 data URL（或纯 base64）为 BGR numpy 图像。"""
    text = image_data_url.strip()
    match = _DATA_URL_RE.match(text)
    payload = match.group(1) if match else text
    try:
        raw = base64.b64decode(payload, validate=True)
    except (ValueError, TypeError) as exc:
        raise ValueError("图片数据格式无效，请重新拍摄或选择图片") from exc
    if not raw:
        raise ValueError("图片数据为空")
    if len(raw) > MAX_DECODED_BYTES:
        raise ValueError("图片体积超过 8 MB，请适当缩小裁切区域后重试")
    buf = np.frombuffer(raw, dtype=np.uint8)
    img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        raise ValueError("无法解析图片内容，请使用 PNG 或 JPEG 格式")
    return img


def _resize_for_work(img: np.ndarray, max_dim: int = MAX_WORK_DIM) -> np.ndarray:
    h, w = img.shape[:2]
    scale = min(1.0, max_dim / max(h, w))
    if scale < 1.0:
        img = cv2.resize(
            img,
            (max(2, round(w * scale)), max(2, round(h * scale))),
            interpolation=cv2.INTER_AREA,
        )
    return img


def _illumination_normalize(gray: np.ndarray) -> np.ndarray:
    """用大尺度背景除法消除桌面台灯造成的明暗梯度阴影。"""
    h, w = gray.shape[:2]
    k = max(31, (min(h, w) // 8) | 1)
    bg = cv2.GaussianBlur(gray, (k, k), 0).astype(np.float32)
    norm = np.clip((gray.astype(np.float32) / np.maximum(bg, 1.0)) * 255.0, 0, 255)
    return norm.astype(np.uint8)


def _zhang_suen_thin(binary: np.ndarray, max_iters: int = 80) -> np.ndarray:
    """纯 NumPy 向量化 Zhang-Suen 单像素骨架细化（避免依赖 opencv-contrib）。"""
    img = (binary > 0).astype(np.uint8)
    if img.sum() == 0:
        return img
    # 四周留 1 像素边框防止越界
    img[0, :] = 0
    img[-1, :] = 0
    img[:, 0] = 0
    img[:, -1] = 0

    for _ in range(max_iters):
        changed = False
        for step in (0, 1):
            p2 = img[:-2, 1:-1]
            p3 = img[:-2, 2:]
            p4 = img[1:-1, 2:]
            p5 = img[2:, 2:]
            p6 = img[2:, 1:-1]
            p7 = img[2:, :-2]
            p8 = img[1:-1, :-2]
            p9 = img[:-2, :-2]

            neighbors = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9
            transitions = (
                ((p2 == 0) & (p3 == 1)).astype(np.uint8)
                + ((p3 == 0) & (p4 == 1)).astype(np.uint8)
                + ((p4 == 0) & (p5 == 1)).astype(np.uint8)
                + ((p5 == 0) & (p6 == 1)).astype(np.uint8)
                + ((p6 == 0) & (p7 == 1)).astype(np.uint8)
                + ((p7 == 0) & (p8 == 1)).astype(np.uint8)
                + ((p8 == 0) & (p9 == 1)).astype(np.uint8)
                + ((p9 == 0) & (p2 == 1)).astype(np.uint8)
            )
            center = img[1:-1, 1:-1]
            cond = (center == 1) & (neighbors >= 2) & (neighbors <= 6) & (transitions == 1)
            if step == 0:
                cond &= (p2 * p4 * p6 == 0) & (p4 * p6 * p8 == 0)
            else:
                cond &= (p2 * p4 * p8 == 0) & (p2 * p6 * p8 == 0)
            if np.any(cond):
                img[1:-1, 1:-1][cond] = 0
                changed = True
        if not changed:
            break
    return img


def _trace_skeleton(skel: np.ndarray) -> list[Polyline]:
    """将 1 像素宽的二值骨架/边缘图追踪为连续有序折线（优先从端点与交叉点出发）。"""
    ys, xs = np.nonzero(skel)
    if len(xs) == 0:
        return []
    pixels = {(int(x), int(y)) for x, y in zip(xs.tolist(), ys.tolist())}
    # 8 邻域（正交优先于对角，使走线更规整）
    dirs = [
        (1, 0),
        (-1, 0),
        (0, 1),
        (0, -1),
        (1, 1),
        (-1, -1),
        (1, -1),
        (-1, 1),
    ]
    adj: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for px, py in pixels:
        adj[(px, py)] = [
            (px + dx, py + dy) for dx, dy in dirs if (px + dx, py + dy) in pixels
        ]

    visited_edges: set[tuple[tuple[int, int], tuple[int, int]]] = set()

    def edge_key(a: tuple[int, int], b: tuple[int, int]):
        return (a, b) if a <= b else (b, a)

    def trace_from(start: tuple[int, int], first_next: tuple[int, int]) -> Polyline:
        path: list[tuple[int, int]] = [start, first_next]
        visited_edges.add(edge_key(start, first_next))
        prev, curr = start, first_next
        while True:
            nbs = adj[curr]
            # 遇到非单纯链节（分叉点且度数 != 2）时停下，避免把十字交叉拧成死结
            if len(nbs) != 2:
                break
            nxt = nbs[0] if nbs[1] == prev else nbs[1]
            ek = edge_key(curr, nxt)
            if ek in visited_edges:
                break
            visited_edges.add(ek)
            path.append(nxt)
            prev, curr = curr, nxt
            if curr == start:
                break
        return [(float(x), float(y)) for x, y in path]

    polylines: list[Polyline] = []
    # 1. 先从端点(deg==1)和分叉点(deg>=3)出发，确保所有开放线条完整追踪
    specials = sorted(p for p, nbs in adj.items() if len(nbs) != 2)
    for node in specials:
        for nb in adj[node]:
            if edge_key(node, nb) not in visited_edges:
                polylines.append(trace_from(node, nb))

    # 2. 再追踪纯闭合环（所有点度数均为 2）
    for node in sorted(pixels):
        for nb in adj[node]:
            if edge_key(node, nb) not in visited_edges:
                polylines.append(trace_from(node, nb))

    return polylines


def _polyline_length(pl: Polyline) -> float:
    total = 0.0
    for i in range(1, len(pl)):
        total += math.hypot(pl[i][0] - pl[i - 1][0], pl[i][1] - pl[i - 1][1])
    return total


def _rdp(pts: Polyline, tol: float) -> Polyline:
    if len(pts) <= 2 or tol <= 0:
        return list(pts)
    x0, y0 = pts[0]
    x1, y1 = pts[-1]
    dx, dy = x1 - x0, y1 - y0
    seg_len = math.hypot(dx, dy)
    best_idx = 0
    best_dist = -1.0
    for idx in range(1, len(pts) - 1):
        px, py = pts[idx]
        if seg_len < 1e-9:
            dist = math.hypot(px - x0, py - y0)
        else:
            dist = abs(dy * px - dx * py + x1 * y0 - y1 * x0) / seg_len
        if dist > best_dist:
            best_dist = dist
            best_idx = idx
    if best_dist > tol:
        left = _rdp(pts[: best_idx + 1], tol)
        right = _rdp(pts[best_idx:], tol)
        return left[:-1] + right
    return [pts[0], pts[-1]]


def _stitch_polylines(polylines: list[Polyline], max_gap: float) -> list[Polyline]:
    """合并首尾距离很近的碎折线，大幅减少写字机抬落笔次数。"""
    if len(polylines) <= 1 or max_gap <= 0:
        return polylines
    remaining = [list(pl) for pl in polylines if len(pl) >= 2]
    merged: list[Polyline] = []
    while remaining:
        curr = remaining.pop(0)
        extended = True
        while extended and remaining:
            extended = False
            best_i = -1
            best_d = max_gap
            best_mode = 0  # 0: curr_end->cand_start, 1: curr_end->cand_end, 2: curr_start->cand_end, 3: curr_start->cand_start
            c_start, c_end = curr[0], curr[-1]
            for i, cand in enumerate(remaining):
                s, e = cand[0], cand[-1]
                for mode, d in (
                    (0, math.hypot(c_end[0] - s[0], c_end[1] - s[1])),
                    (1, math.hypot(c_end[0] - e[0], c_end[1] - e[1])),
                    (2, math.hypot(c_start[0] - e[0], c_start[1] - e[1])),
                    (3, math.hypot(c_start[0] - s[0], c_start[1] - s[1])),
                ):
                    if d < best_d:
                        best_d = d
                        best_i = i
                        best_mode = mode
            if best_i >= 0:
                cand = remaining.pop(best_i)
                if best_mode == 0:
                    curr = curr + cand[1:] if best_d < 1.5 else curr + cand
                elif best_mode == 1:
                    rev = list(reversed(cand))
                    curr = curr + rev[1:] if best_d < 1.5 else curr + rev
                elif best_mode == 2:
                    curr = cand + curr[1:] if best_d < 1.5 else cand + curr
                else:
                    rev = list(reversed(cand))
                    curr = rev + curr[1:] if best_d < 1.5 else rev + curr
                extended = True
        merged.append(curr)
    return merged


def _order_nearest(polylines: list[Polyline]) -> list[Polyline]:
    """贪心最近邻重排笔画顺序，缩短机械臂空移路径。"""
    if len(polylines) <= 1:
        return polylines
    remaining = [list(pl) for pl in polylines]
    ordered: list[Polyline] = []
    cx, cy = 0.0, 0.0
    while remaining:
        best_i = 0
        best_d = float("inf")
        best_rev = False
        for i, pl in enumerate(remaining):
            d0 = math.hypot(pl[0][0] - cx, pl[0][1] - cy)
            d1 = math.hypot(pl[-1][0] - cx, pl[-1][1] - cy)
            if d0 < best_d:
                best_d, best_i, best_rev = d0, i, False
            if d1 < best_d:
                best_d, best_i, best_rev = d1, i, True
        chosen = remaining.pop(best_i)
        if best_rev:
            chosen = list(reversed(chosen))
        ordered.append(chosen)
        cx, cy = chosen[-1]
    return ordered


def _extract_sketch(
    gray: np.ndarray,
    detail: float,
    simplify: float,
    min_length: float,
    invert: bool,
) -> list[Polyline]:
    """白纸黑线单线提取（去阴影 + 自适应阈值 + Zhang-Suen 细化）。"""
    norm = _illumination_normalize(gray)
    if invert:
        norm = 255 - norm
    blur = cv2.GaussianBlur(norm, (3, 3), 0)
    # detail 越高，自适应阈值常数 C 越小（越容易检出淡笔迹）
    c_val = round(19 - detail * 13)  # detail=0 -> 19, detail=1 -> 6
    block = max(15, (min(gray.shape[:2]) // 18) | 1)
    mask = cv2.adaptiveThreshold(
        blur,
        255,
        cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv2.THRESH_BINARY_INV,
        block,
        max(3, c_val),
    )
    # 轻微闭运算修补断墨，再开运算去孤立椒盐噪点
    k3 = np.ones((3, 3), np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, k3, iterations=1)
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
    min_area = max(4, round(4 + min_length * 28))
    cleaned = np.zeros_like(mask)
    for lbl in range(1, num_labels):
        if stats[lbl, cv2.CC_STAT_AREA] >= min_area:
            cleaned[labels == lbl] = 255
    skel = _zhang_suen_thin(cleaned)
    raw = _trace_skeleton(skel)
    # 过滤毛刺短枝并合并邻近断线
    diag = math.hypot(gray.shape[1], gray.shape[0])
    min_len_px = max(3.0, diag * (0.004 + min_length * 0.028))
    stitch_gap = max(2.0, diag * (0.004 + (1.0 - detail) * 0.006))
    stitched = _stitch_polylines(raw, stitch_gap)
    filtered = [pl for pl in stitched if _polyline_length(pl) >= min_len_px]
    tol = 0.6 + simplify * 3.2
    simplified = [_rdp(pl, tol) for pl in filtered]
    return [pl for pl in simplified if len(pl) >= 2]


def _extract_contour(
    gray: np.ndarray,
    detail: float,
    simplify: float,
    min_length: float,
    invert: bool,
) -> list[Polyline]:
    """实物/照片轮廓线提取（双边保边滤波 + Canny + 追踪）。"""
    work = (255 - gray) if invert else gray
    smooth = cv2.bilateralFilter(work, d=7, sigmaColor=55, sigmaSpace=55)
    median = float(np.median(smooth))
    # detail 越高，Canny 阈值越低（边缘越丰富）
    sigma = 0.55 - detail * 0.32  # 0.55..0.23
    low = max(15, round((1.0 - sigma) * median * (1.25 - detail * 0.55)))
    high = max(low + 25, round((1.0 + sigma) * median * (1.35 - detail * 0.35)))
    edges = cv2.Canny(smooth, low, high)
    skel = _zhang_suen_thin(edges, max_iters=12)
    raw = _trace_skeleton(skel)
    diag = math.hypot(gray.shape[1], gray.shape[0])
    min_len_px = max(5.0, diag * (0.007 + min_length * 0.04))
    stitch_gap = max(2.5, diag * 0.008)
    stitched = _stitch_polylines(raw, stitch_gap)
    filtered = [pl for pl in stitched if _polyline_length(pl) >= min_len_px]
    tol = 0.8 + simplify * 3.8
    simplified = [_rdp(pl, tol) for pl in filtered]
    return [pl for pl in simplified if len(pl) >= 2]


def _extract_silhouette(
    gray: np.ndarray,
    detail: float,
    simplify: float,
    min_length: float,
    invert: bool,
) -> tuple[list[Polyline], list[str | None]]:
    """剪影/徽章封闭轮廓提取（支持实心涂黑填充）。"""
    norm = _illumination_normalize(gray)
    if invert:
        norm = 255 - norm
    blur = cv2.GaussianBlur(norm, (5, 5), 0)
    otsu_val, _ = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
    # detail 微调黑白分割偏移
    thresh = int(np.clip(otsu_val + (detail - 0.5) * 44, 15, 240))
    _, mask = cv2.threshold(blur, thresh, 255, cv2.THRESH_BINARY_INV)
    k3 = np.ones((3, 3), np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, k3, iterations=1)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, k3, iterations=1)
    contours, _ = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    h, w = gray.shape[:2]
    min_area = max(12.0, (w * h) * (0.00025 + min_length * 0.003))
    eps_factor = 0.0015 + simplify * 0.008
    polylines: list[Polyline] = []
    fill_rules: list[str | None] = []
    for cnt in contours:
        if cv2.contourArea(cnt) < min_area:
            continue
        peri = cv2.arcLength(cnt, True)
        approx = cv2.approxPolyDP(cnt, max(0.8, eps_factor * peri), True)
        if len(approx) < 3:
            continue
        pts = [(float(p[0][0]), float(p[0][1])) for p in approx]
        pts.append(pts[0])
        polylines.append(pts)
        fill_rules.append("evenodd")
    return polylines, fill_rules


def vectorize_photo(
    image_data_url: str,
    *,
    mode: Literal["sketch", "contour", "silhouette"] = "sketch",
    detail: float = 0.55,
    simplify: float = 0.35,
    min_length: float = 0.25,
    invert: bool = False,
    width_mm: float = 90.0,
) -> dict:
    """
    将实拍/上传图片转为 Pygmalion Vector 可直接使用的归一化 SVG 路径数据。

    返回字段可直接构造 Vector 元素：
    width_mm, height_mm, paths, fill_rules, draw_mode, stroke_count, point_count, trimmed
    """
    bgr = decode_image(image_data_url)
    work = _resize_for_work(bgr, MAX_WORK_DIM)
    gray = cv2.cvtColor(work, cv2.COLOR_BGR2GRAY)

    fill_rules: list[str | None] = []
    if mode == "sketch":
        polylines = _extract_sketch(gray, detail, simplify, min_length, invert)
        draw_mode: Literal["outline", "solid"] = "outline"
    elif mode == "contour":
        polylines = _extract_contour(gray, detail, simplify, min_length, invert)
        draw_mode = "outline"
    else:
        polylines, fill_rules = _extract_silhouette(
            gray, detail, simplify, min_length, invert
        )
        draw_mode = "solid" if fill_rules else "outline"

    if not polylines:
        raise ValueError(
            "未检测到清晰线条，请尝试调高「细节程度」、调低「碎点过滤」或勾选「反色」"
        )

    trimmed = False
    if len(polylines) > MAX_PATHS:
        trimmed = True
        paired = list(
            zip(
                polylines,
                fill_rules if fill_rules else [None] * len(polylines),
            )
        )
        # 优先保留最长/最显著的主体笔画
        paired.sort(key=lambda item: _polyline_length(item[0]), reverse=True)
        paired = paired[:MAX_PATHS]
        polylines = [p[0] for p in paired]
        fill_rules = [p[1] for p in paired] if fill_rules else []

    if mode != "silhouette":
        polylines = _order_nearest(polylines)

    all_pts = [pt for pl in polylines for pt in pl]
    x0 = min(p[0] for p in all_pts)
    x1 = max(p[0] for p in all_pts)
    y0 = min(p[1] for p in all_pts)
    y1 = max(p[1] for p in all_pts)
    span_x = max(x1 - x0, 1.0)
    span_y = max(y1 - y0, 1.0)

    target_w = max(15.0, min(190.0, float(width_mm)))
    raw_h = target_w * (span_y / span_x)
    target_h = max(8.0, min(250.0, round(raw_h, 2)))
    if raw_h > 250.0:
        # 极瘦长图像按最大高度等比回缩宽度，防止超出 A4 纸面
        target_w = max(10.0, round(250.0 * (span_x / span_y), 2))

    paths: list[str] = []
    kept_fill_rules: list[str | None] = []
    point_count = 0
    max_total_segments = 8500
    for idx, pl in enumerate(polylines):
        closed = mode == "silhouette"
        pts_use = pl[:-1] if (closed and len(pl) > 2 and pl[0] == pl[-1]) else pl
        seg_cost = len(pts_use) + (1 if closed else 0)
        if paths and point_count + seg_cost > max_total_segments:
            trimmed = True
            break
        cmds: list[str] = []
        for i, (px, py) in enumerate(pts_use):
            nx = max(0.0, min(1.0, (px - x0) / span_x))
            ny = max(0.0, min(1.0, (py - y0) / span_y))
            cmds.append(f"{'M' if i == 0 else 'L'} {nx:.4f},{ny:.4f}")
        if closed:
            cmds.append("Z")
        paths.append(" ".join(cmds))
        if mode == "silhouette":
            kept_fill_rules.append(fill_rules[idx] if idx < len(fill_rules) else "evenodd")
        point_count += len(pts_use)

    return {
        "width_mm": round(target_w, 2),
        "height_mm": round(target_h, 2),
        "paths": paths,
        "fill_rules": kept_fill_rules if mode == "silhouette" else [],
        "draw_mode": draw_mode,
        "stroke_count": len(paths),
        "point_count": point_count,
        "trimmed": trimmed,
    }
