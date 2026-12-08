"""仅从 Hugging Face Parquet 数据集加载单线字形。"""

import threading
from pathlib import Path
from typing import Protocol

from .dataset import load_parquet_font

Polyline = list[tuple[float, float]]


class GlyphSource(Protocol):
    def strokes(self, ch: str) -> list[Polyline]: ...
    def supports(self, ch: str) -> bool: ...


_CACHE_LOCK = threading.RLock()
_DATA_CACHE: dict[tuple[str, int, int], dict[str, list[Polyline]]] = {}


class CJKSource:
    """数据集字形；坐标单位为 em，字格中心为原点，y 向下。"""

    def __init__(self, path: str | Path):
        path = Path(path)
        if path.suffix != ".parquet":
            raise ValueError("字体仅支持 Hugging Face Parquet 数据集")
        stat = path.stat()
        key = (str(path.resolve()), stat.st_size, stat.st_mtime_ns)
        with _CACHE_LOCK:
            if key not in _DATA_CACHE:
                preserve_origins: set[str] = set()
                raw = load_parquet_font(path, preserve_origins=preserve_origins)
                glyphs = {}
                for ch, strokes in raw.items():
                    polys = [
                        [(float(x), float(y)) for x, y in stroke]
                        for stroke in strokes
                        if len(stroke) >= 2
                    ]
                    if polys:
                        glyphs[ch] = (
                            polys if ch in preserve_origins else self._center_ink(polys)
                        )
                _DATA_CACHE[key] = glyphs
            self._data = _DATA_CACHE[key]

    @staticmethod
    def _center_ink(polys: list[Polyline]) -> list[Polyline]:
        """以每个字自己的墨迹框居中，过大的字形等比缩入一个 em。

        导入字库以整套字体的公共框心归一化；对于「一」这类只占一条细横
        的字，公共框会把它留在格子的顶端或底端。排版传入的是字格中心，
        因而应在字形层消除这份单字偏移。这样既保留字的实际大小，也让
        所有“占不满字格”的字落在自己的格心。部分原始字形宽高超过
        一个 em，必须等比缩小，否则按字格排版时会越界；小字不放大，
        笔画比例与顺序保持不变。preserve_origin 字形不经过此转换。
        """
        points = [point for poly in polys for point in poly]
        if not points:
            return polys
        xs, ys = zip(*points)
        dx = -((min(xs) + max(xs)) / 2.0)
        dy = -((min(ys) + max(ys)) / 2.0)
        extent = max(max(xs) - min(xs), max(ys) - min(ys))
        scale = 1.0 / extent if extent > 1.0 else 1.0
        return [
            [((x + dx) * scale, (y + dy) * scale) for x, y in poly] for poly in polys
        ]

    @property
    def points(self) -> int:
        return sum(len(stroke) for strokes in self._data.values() for stroke in strokes)

    @property
    def loaded(self) -> bool:
        return bool(self._data)

    def __len__(self) -> int:
        return len(self._data)

    def strokes(self, ch: str) -> list[Polyline]:
        return self._data.get(ch, [])

    def supports(self, ch: str) -> bool:
        return ch in self._data


class PersonalGlyphSource:
    """用户亲手采集的个人真迹字库，支持同字多变体按确定性随机轮换。"""

    def __init__(self, variants: dict[str, list[list[Polyline]]]):
        self._variants = variants

    def strokes(self, ch: str) -> list[Polyline]:
        items = self._variants.get(ch)
        return items[0] if items else []

    def strokes_for(self, ch: str, rng) -> list[Polyline]:
        items = self._variants.get(ch)
        if not items:
            return []
        if len(items) == 1:
            return items[0]
        return items[rng.randrange(len(items))]

    def supports(self, ch: str) -> bool:
        return ch in self._variants


class CompositeSource:
    """所选数据集优先，其余数据集补充缺字。"""

    def __init__(self, sources: list[GlyphSource]):
        self.sources = sources
        self.warnings: list[str] = []

    def prepare_chars(self, text: str) -> None:
        """数据集已在构造时加载完成。"""

    def strokes(self, ch: str) -> list[Polyline]:
        for src in self.sources:
            if src.supports(ch):
                return src.strokes(ch)
        return []

    def strokes_for(self, ch: str, rng) -> list[Polyline]:
        for src in self.sources:
            if src.supports(ch):
                if hasattr(src, "strokes_for"):
                    return src.strokes_for(ch, rng)
                return src.strokes(ch)
        return []

    def supports(self, ch: str) -> bool:
        return any(src.supports(ch) for src in self.sources)

    def missing(self, text: str) -> list[str]:
        """返回 text 里画不出来的字（去重、保序）。界面用它提示用户。"""
        seen: dict[str, None] = {}
        for ch in text:
            if ch.isspace():
                continue
            if not self.supports(ch):
                seen.setdefault(ch, None)
        return list(seen)


def source_from_dir(
    root: str | Path,
    font: str | None = None,
    *,
    include_personal: bool = False,
) -> CompositeSource:
    from .registry import resolve_chain

    chain: list[GlyphSource] = []
    if include_personal:
        from ..personal import repository as personal_repo

        variants = personal_repo.glyph_map()
        if variants:
            chain.append(PersonalGlyphSource(variants))
    chain.extend(CJKSource(path) for path in resolve_chain(Path(root), font))
    return CompositeSource(chain)
