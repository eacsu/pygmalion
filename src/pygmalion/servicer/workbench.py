"""文档变换，不创建任务或持有设备。"""

import uuid

from ..schemas.canvas import (
    FitRequest,
    PhotoImportRequest,
    SvgImportRequest,
    Table,
    Vector,
)
from ..writing.canvas import fit_table, prepare_canvas
from .errors import ServiceError


def fit_document_table(data: FitRequest):
    table = next(
        (
            e
            for e in data.document.elements
            if e.id == data.element_id and isinstance(e, Table)
        ),
        None,
    )
    if table is None:
        raise ServiceError("invalid", {"error": "未找到表格"})
    try:
        fitted, diagnostics = fit_table(table)
        if not diagnostics:
            document = data.document.model_copy(update={"elements": [fitted]})
            prepared, _ = prepare_canvas(document)
            diagnostics = [d for d in prepared.diagnostics if d["code"] == "overflow"]
        return {
            "table": (table if diagnostics else fitted).model_dump(),
            "diagnostics": diagnostics,
            "success": not diagnostics,
        }
    except ValueError as exc:
        raise ServiceError("invalid", {"error": str(exc)})


def import_vector(data: SvgImportRequest) -> Vector:
    from ..drawing.svg import import_svg

    try:
        result = import_svg(data.source)
        return Vector(id=uuid.uuid4().hex, name=data.name, **result)
    except ValueError as exc:
        raise ServiceError("invalid", {"error": str(exc)})


def import_photo(data: PhotoImportRequest) -> dict:
    from ..drawing.photo import vectorize_photo

    try:
        result = vectorize_photo(
            data.image_data_url,
            mode=data.mode,
            detail=data.detail,
            simplify=data.simplify,
            min_length=data.min_length,
            invert=data.invert,
            width_mm=data.width_mm,
        )
        element = Vector(
            id=uuid.uuid4().hex,
            name=data.name,
            width_mm=result["width_mm"],
            height_mm=result["height_mm"],
            paths=result["paths"],
            fill_rules=result["fill_rules"],
            draw_mode=result["draw_mode"],
            lock_aspect=True,
        )
        return {
            "element": element,
            "stroke_count": result["stroke_count"],
            "point_count": result["point_count"],
            "trimmed": result["trimmed"],
        }
    except ValueError as exc:
        raise ServiceError("invalid", {"error": str(exc)})
