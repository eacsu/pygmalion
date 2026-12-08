import { useCircuitRender } from "./useCircuitRender";
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { formatDuration, estimateHelp } from "./timing";
import { CircuitHits, CircuitInspector } from "./CircuitEditor";
import { MeasurementTool } from "./MeasurementTool";
import { DefaultFontSize } from "./DefaultFontSize";
import { HandwritingPanel } from "./HandwritingPanel";
import { SnapDrawDialog } from "./SnapDrawDialog";
import { StampPickerDialog } from "./StampPickerDialog";
import { PenAnchorMarker } from "./PenAnchorMarker";
import { NumberField, NumberFieldsProvider } from "./NumberField";
import { usePaperViewport } from "./usePaperViewport";
import { useResource, type Fonts, type PersonalGlyphList } from "./api";
import { Button, Dialog, Help, AlignmentGroup } from "./ui";
import { useWorkbench } from "./useWorkbench";
import {
  newText,
  elementName,
  newTable,
  newVector,
  pageSize,
  previewBounds,
  resizeElement,
  cellBox,
  mergeCells,
  splitCell,
  changeTrack,
  type PaperElement,
  type Table,
  type Cell,
} from "./canvas";

type WorkbenchModel = ReturnType<typeof useWorkbench>;
function InlineEditor({
  value,
  change,
  finish,
  begin,
  composing,
  label,
  size,
}: {
  value: string;
  change: (text: string) => void;
  finish: () => void;
  begin: () => void;
  composing: (active: boolean) => void;
  label: string;
  size: number;
}) {
  return (
    <textarea
      autoFocus
      className="paper-inline-editor"
      aria-label={label}
      value={value}
      spellCheck={false}
      style={{ fontSize: Math.max(12, size) }}
      onFocus={begin}
      onChange={(event) => change(event.target.value)}
      onCompositionStart={() => composing(true)}
      onCompositionEnd={(event) => {
        change(event.currentTarget.value);
        composing(false);
      }}
      onBlur={() => {
        composing(false);
        finish();
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.stopPropagation();
        if (
          event.key === "Escape" ||
          (event.key === "Enter" && (event.ctrlKey || event.metaKey))
        ) {
          event.preventDefault();
          const container = event.currentTarget.parentElement;
          event.currentTarget.blur();
          if (container?.matches(".cell-hit-target")) {
            // 单元格容器不会卸载，立即恢复焦点以接住紧随 Esc 的方向键。
            container.focus();
          } else {
            requestAnimationFrame(() =>
              container
                ?.querySelector<HTMLElement>(".text-hit-target")
                ?.focus(),
            );
          }
        }
      }}
    />
  );
}
type WorkbenchProps = {
  model: WorkbenchModel;
  documentHost: HTMLDivElement | null;
  busy: boolean;
  onHelp: () => void;
  onOpenLibrary: () => void;
};

export function Workbench(props: WorkbenchProps) {
  return (
    <NumberFieldsProvider report={props.model.reportInput}>
      <WorkbenchContent {...props} />
    </NumberFieldsProvider>
  );
}

function WorkbenchContent({
  model: m,
  documentHost,
  busy,
  onHelp,
  onOpenLibrary,
}: WorkbenchProps) {
  const root = useRef<HTMLDivElement>(null);
  const d = m.document;
  const inkBounds = m.imageBounds ?? previewBounds(d);
  const [selected, setSelected] = useState<string>();
  const [penSelected, setPenSelected] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [circuitEditing, setCircuitEditing] = useState<string>();
  const [circuitComponent, setCircuitComponent] = useState<string>();
  const [allSelected, setAllSelected] = useState<string[]>([]);
  const selectedCount = d.elements.filter((e) =>
    allSelected.includes(e.id),
  ).length;
  const [extendSelection, setExtendSelection] = useState(false);
  const [cellSelection, setCellSelection] = useState<
    { row: number; col: number }[]
  >([]);
  const [editing, setEditing] = useState<{
    id: string;
    row?: number;
    col?: number;
  }>();
  const [fitHelp, setFitHelp] = useState(false);
  const [deletion, setDeletion] = useState<{
    table: Table;
    axis: "row" | "col";
    index: number;
  }>();
  const [inspectorOpen, setInspectorOpen] = useState(
    () => window.matchMedia("(min-width: 651px)").matches,
  );

  const [drag, setDrag] = useState<PaperElement>();
  const dragValue = useRef<PaperElement | undefined>(undefined);
  const pointer = useRef<
    | {
        x: number;
        y: number;
        element: PaperElement;
        mode: "move" | "resize" | "row" | "col";
        index?: number;
      }
    | undefined
  >(undefined);
  const file = useRef<HTMLInputElement>(null);
  const svgFile = useRef<HTMLInputElement>(null);
  const fonts = useResource<Fonts>("/api/v1/fonts");
  const personalGlyphs = useResource<PersonalGlyphList>(
    "/api/v1/personal/glyphs",
  );
  const [stampPickerOpen, setStampPickerOpen] = useState(false);
  const [snapDrawOpen, setSnapDrawOpen] = useState(false);
  const [width, height] = pageSize(d);
  const viewport = usePaperViewport(width, height);
  const { stage, paper, zoom, setZoom, scale } = viewport;
  const element = d.elements.find((e) => e.id === selected);
  const table = element?.type === "table" ? element : undefined;
  const chosenCells =
    table?.cells.filter((c) =>
      cellSelection.some((s) => s.row === c.row && s.col === c.col),
    ) || [];
  const circuitElement = element?.type === "circuit" ? element : undefined;
  const circuitRender = useCircuitRender(circuitElement);
  const activeCell = chosenCells[0];
  const penAnchor = d.pen_anchor ?? { x_mm: 0, y_mm: 0 };
  const penX = viewport.view.x + penAnchor.x_mm * scale;
  const penY = viewport.view.y + penAnchor.y_mm * scale;
  const penObscured =
    inspectorOpen &&
    window.matchMedia("(max-width: 650px)").matches &&
    penX >= viewport.view.width - Math.min(304, viewport.view.width);
  const penOutside =
    viewport.view.width > 0 &&
    (penObscured ||
      penX < 2 ||
      penY < 20 ||
      penX > viewport.view.width - 20 ||
      penY > viewport.view.height - 2);
  const cursorLabel = viewport.cursor
    ? `${viewport.cursor.x.toFixed(2)}, ${viewport.cursor.y.toFixed(2)} mm`
    : "0, 0 mm";
  const errors = (m.preview?.diagnostics || []).filter(
    (d) => d.severity === "error",
  );
  const noFonts =
    !!fonts.data && !fonts.data.fonts.some((font) => font.available);
  const fontError =
    noFonts &&
    d.elements.some(
      (element) =>
        element.type === "text" ||
        element.type === "table" ||
        (element.type === "circuit" &&
          element.circuit.components.some(
            (c) => c.reference || c.value || c.label,
          )),
    );
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        m.composing ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        document.querySelector('dialog[open],[role="dialog"]')
      )
        return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(".editor-defaults")) return;
      if (
        target?.closest('input,textarea,select,[contenteditable="true"]') &&
        !root.current?.contains(target) &&
        !target.closest(".document-toolbar")
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (m.locked || pointer.current) return;
      if (key === "y" || event.shiftKey) m.redo();
      else m.undo();
    };
    document.addEventListener("keydown", shortcut, true);
    return () => document.removeEventListener("keydown", shortcut, true);
  }, [m]);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        m.composing ||
        event.altKey ||
        document.querySelector('dialog[open],[role="dialog"]') ||
        target?.closest(
          'input,textarea,select,[contenteditable]:not([contenteditable="false"])',
        )
      )
        return;
      const all =
        (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a";
      const remove =
        !event.ctrlKey &&
        !event.metaKey &&
        (event.key === "Delete" || event.key === "Backspace");
      if (!all && !remove) return;
      const ids = allSelected.length ? allSelected : selected ? [selected] : [];
      if (
        remove &&
        !ids.some((id) => m.document.elements.some((e) => e.id === id))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (m.locked || pointer.current) return;
      m.endEdit();
      setEditing(undefined);
      setCellSelection([]);
      setExtendSelection(false);
      setSelected(undefined);
      if (all) setAllSelected(m.document.elements.map((e) => e.id));
      else {
        m.change(
          "elements",
          m.document.elements.filter((e) => !ids.includes(e.id)),
        );
        setAllSelected([]);
      }
      root.current
        ?.querySelector<HTMLElement>(".page-preview")
        ?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", shortcut, true);
    return () => document.removeEventListener("keydown", shortcut, true);
  }, [m, selected, allSelected]);
  function select(id?: string) {
    setMeasuring(false);
    setPenSelected(false);
    m.endEdit();
    m.setComposing(false);
    setSelected(id);
    setAllSelected([]);
    if (id && window.matchMedia("(min-width: 651px)").matches)
      setInspectorOpen(true);
    setExtendSelection(false);
    setCellSelection([]);
    setEditing(undefined);
  }
  function selectPen() {
    select();
    setPenSelected(true);
    if (window.matchMedia("(min-width: 651px)").matches) setInspectorOpen(true);
  }
  function safe(action: () => void) {
    try {
      action();
    } catch (e) {
      m.notify(e instanceof Error ? e.message : "操作失败", true);
    }
  }
  function request(action: "new" | "open") {
    if (m.locked) return;
    select();
    if (action === "new") void m.newDocument();
    else onOpenLibrary();
  }
  function patch(changes: Partial<PaperElement>) {
    if (element) m.replaceElement({ ...element, ...changes } as PaperElement);
  }
  function updateCell(changes: Partial<Cell>) {
    if (table && activeCell)
      m.replaceElement({
        ...table,
        cells: table.cells.map((c) =>
          chosenCells.includes(c) ? { ...c, ...changes } : c,
        ),
      });
  }
  function chooseCell(t: Table, c: Cell, range: boolean) {
    m.endEdit();
    m.setComposing(false);
    setEditing(undefined);
    setSelected(t.id);
    setAllSelected([]);
    if (window.matchMedia("(min-width: 651px)").matches) setInspectorOpen(true);
    if (range && selected === t.id && activeCell) {
      const r0 = Math.min(activeCell.row, c.row),
        c0 = Math.min(activeCell.col, c.col),
        r1 = Math.max(activeCell.row + activeCell.rowspan, c.row + c.rowspan),
        c1 = Math.max(activeCell.col + activeCell.colspan, c.col + c.colspan);
      setCellSelection(
        t.cells
          .filter(
            (v) =>
              v.row < r1 &&
              v.row + v.rowspan > r0 &&
              v.col < c1 &&
              v.col + v.colspan > c0,
          )
          .map((v) => ({ row: v.row, col: v.col })),
      );
    } else setCellSelection([{ row: c.row, col: c.col }]);
  }
  function finishText(key: string) {
    m.endEdit(key);
    setEditing(undefined);
  }
  function begin(
    e: ReactPointerEvent<HTMLButtonElement>,
    element: PaperElement,
    mode: "move" | "resize" | "row" | "col",
    index?: number,
  ) {
    if (m.locked || e.button !== 0) return;
    m.endEdit();
    m.setComposing(false);
    e.preventDefault();
    e.stopPropagation();
    setSelected(element.id);
    setAllSelected([]);
    setEditing(undefined);
    e.currentTarget.setPointerCapture(e.pointerId);
    pointer.current = { x: e.clientX, y: e.clientY, element, mode, index };
    dragValue.current = element;
    setDrag(element);
  }
  function move(e: ReactPointerEvent<HTMLButtonElement>) {
    const p = pointer.current;
    if (!p) return;
    const dx = (e.clientX - p.x) / scale,
      dy = (e.clientY - p.y) / scale,
      el = p.element;
    let next = el;
    if (p.mode === "move")
      next = {
        ...el,
        x_mm: el.x_mm + dx,
        y_mm: el.y_mm + dy,
      };
    else if (p.mode === "resize")
      next = resizeElement(
        el,
        Math.max(3, el.width_mm + dx),
        Math.max(3, el.height_mm + dy),
      );
    else if (el.type === "table") {
      const key = p.mode === "row" ? "row_heights" : "column_widths",
        i = p.index!,
        sizes = [...el[key]];
      const delta = Math.max(
        0.5 - sizes[i],
        Math.min(sizes[i + 1] - 0.5, p.mode === "row" ? dy : dx),
      );
      sizes[i] += delta;
      sizes[i + 1] -= delta;
      next = { ...el, [key]: sizes };
    }
    dragValue.current = next;
    setDrag(next);
  }
  function finish(e: ReactPointerEvent<HTMLButtonElement>) {
    if (!pointer.current) return;
    if (
      !m.locked &&
      dragValue.current &&
      JSON.stringify(dragValue.current) !==
        JSON.stringify(pointer.current.element)
    )
      m.replaceElement(dragValue.current);
    pointer.current = undefined;
    dragValue.current = undefined;
    setDrag(undefined);
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
  }
  const dragProps = {
    onPointerMove: move,
    onPointerUp: finish,
    onPointerCancel: () => {
      pointer.current = undefined;
      dragValue.current = undefined;
      setDrag(undefined);
    },
  };
  function track(axis: "row" | "col", remove: boolean) {
    if (!table) return;
    const index = activeCell?.[axis] ?? 0;
    if (
      remove &&
      table.cells.some(
        (c) =>
          c[axis] <= index &&
          c[axis] + c[axis === "row" ? "rowspan" : "colspan"] > index &&
          c.text.trim(),
      )
    )
      setDeletion({ table, axis, index });
    else
      safe(() => {
        m.replaceElement(changeTrack(table, axis, index, remove));
        setCellSelection([]);
      });
  }
  function setTrack(axis: "row" | "col", index: number, value: number) {
    if (!table) return;
    const key = axis === "row" ? "row_heights" : "column_widths",
      sizes = [...table[key]],
      other = index === sizes.length - 1 ? index - 1 : index + 1;
    if (other < 0) return;
    const total = sizes[index] + sizes[other];
    if (value < 0.25 || value > total - 0.25) return;
    sizes[index] = value;
    sizes[other] = total - value;
    m.replaceElement({ ...table, [key]: sizes });
  }
  const feedback = fontError
    ? "未找到书写字库，无法生成笔画或开始书写。请安装字体数据集或检查字体目录配置后刷新。"
    : m.error
      ? "预览失败：" + m.error + (m.previewUrl ? "；当前显示上次成功预览" : "")
      : !d.elements.length
        ? "添加文本框、表格或导入 SVG，开始编排纸面"
        : !m.preview
          ? m.previewUrl
            ? "正在更新笔画预览…"
            : "正在生成笔画预览…"
          : errors.length
            ? errors
                .map((v) => v.message)
                .filter((v, i, a) => a.indexOf(v) === i)
                .join("；")
            : !m.preview.can_print
              ? "没有可绘制的内容"
              : busy
                ? "已提交任务独立执行，可继续编排"
                : d.pen_anchor
                  ? "✓ 内容校核通过 · 将按实际笔头位置定位"
                  : "✓ 内容校核通过 · 纸张仅作参考";
  return (
    <div
      ref={root}
      className="single-page-workbench canvas-workbench"
      onFocusCapture={(event) => {
        const target = event.target;
        if (
          target instanceof HTMLInputElement &&
          !target.closest(".editor-defaults") &&
          (target.type === "text" || target.type === "number")
        )
          m.beginEdit(target.getAttribute("aria-label") || target.name);
      }}
      onBlurCapture={(event) => {
        const target = event.target;
        if (
          target instanceof HTMLInputElement &&
          !target.closest(".editor-defaults") &&
          (target.type === "text" || target.type === "number")
        )
          m.endEdit(target.getAttribute("aria-label") || target.name);
      }}
    >
      {documentHost &&
        createPortal(
          <div className="document-toolbar">
            <input
              className="document-name"
              aria-label="文档名称"
              value={d.name}
              maxLength={120}
              disabled={m.locked}
              onChange={(e) => m.change("name", e.target.value)}
            />
            <span
              className="document-save-status muted"
              aria-live="polite"
              title={m.saveError}
            >
              {Object.keys(m.inputErrors).length
                ? "有尚未生效的数值，请修正后保存或书写"
                : m.saveError
                  ? "服务端保存失败"
                  : m.locallySaved
                    ? "已保存到服务端"
                    : "正在同步服务端"}
              {m.saveError && (
                <Button kind="ghost" onClick={m.retrySave}>
                  重试保存
                </Button>
              )}
            </span>
            <div className="document-actions">
              <Button
                kind="ghost"
                disabled={m.locked}
                onClick={() => request("new")}
              >
                新建
              </Button>
              <Button
                kind="ghost"
                disabled={m.locked}
                onClick={() => request("open")}
              >
                打开
              </Button>
              <Button
                kind="ghost"
                disabled={m.locked || !!Object.keys(m.inputErrors).length}
                onClick={m.save}
              >
                保存
              </Button>
            </div>
          </div>,
          documentHost,
        )}
      {m.saveError && (
        <div className="document-sync-error" role="alert">
          <span>{m.saveError}</span>
          <Button
            onClick={() =>
              void m.server
                .create(m.document, true)
                .catch((error) => m.notify(error.message, true))
            }
          >
            另存为新文档
          </Button>
          {m.server.conflict && (
            <Button
              onClick={() =>
                void m.server
                  .reload()
                  .catch((error) => m.notify(error.message, true))
              }
            >
              读取服务端版本（替换本页）
            </Button>
          )}
        </div>
      )}
      <div className="canvas-tools" role="toolbar" aria-label="纸面工具">
        <span className="tool-group-label">插入</span>
        <Button
          disabled={
            m.locked ||
            !m.defaults.data ||
            m.defaults.saving ||
            d.elements.length >= 100
          }
          onClick={() => {
            const e = newText(d, "", m.defaults.data!.font_size_mm);
            m.change("elements", [...d.elements, e]);
            select(e.id);
            setEditing({ id: e.id });
          }}
        >
          添加文本框
        </Button>
        <Button
          disabled={
            m.locked ||
            !m.defaults.data ||
            m.defaults.saving ||
            d.elements.length >= 100
          }
          onClick={() => {
            const e = newTable(d, m.defaults.data!.font_size_mm);
            m.change("elements", [...d.elements, e]);
            select(e.id);
          }}
        >
          添加表格
        </Button>
        <input
          ref={svgFile}
          type="file"
          accept=".svg,image/svg+xml"
          hidden
          aria-label="SVG 文件"
          onChange={async (event) => {
            const input = event.target.files?.[0];
            event.target.value = "";
            if (input) {
              const id = await m.importSvg(input);
              if (id) select(id);
            }
          }}
        />
        <Button
          disabled={m.locked || m.importing || d.elements.length >= 100}
          onClick={() => svgFile.current?.click()}
        >
          {m.importing ? "导入中…" : "导入 SVG"}
        </Button>
        <Button
          disabled={m.locked || d.elements.length >= 100}
          onClick={() => setStampPickerOpen(true)}
        >
          插入签名/标记
        </Button>
        <Button
          disabled={m.locked || d.elements.length >= 100}
          onClick={() => setSnapDrawOpen(true)}
        >
          一拍即画
        </Button>
        <span className="tool-group-label edit-group-label">编辑</span>
        <Button
          kind="ghost"
          className="selection-tool"
          aria-label="选择工具"
          aria-pressed={!viewport.hand}
          onClick={() => {
            setMeasuring(false);
            viewport.setHand(false);
          }}
        >
          选择
        </Button>
        <Button
          kind="ghost"
          aria-label="小手工具 (H)"
          aria-pressed={viewport.hand}
          onClick={() => viewport.setHand(!viewport.hand)}
        >
          小手 H
        </Button>
        <Button
          kind="ghost"
          disabled={m.locked || !m.canUndo}
          onClick={() => {
            setEditing(undefined);
            m.undo();
          }}
        >
          撤销
        </Button>
        <Button
          kind="ghost"
          disabled={m.locked || !m.canRedo}
          onClick={() => {
            setEditing(undefined);
            m.redo();
          }}
        >
          重做
        </Button>
        <Button
          kind="ghost"
          aria-pressed={measuring && !viewport.hand}
          onClick={() => {
            m.endEdit();
            setEditing(undefined);
            viewport.setHand(false);
            setMeasuring((v) => !v);
          }}
        >
          测量
        </Button>
        <span className="tool-group-label view-group-label">视图</span>
        <span className="paper-size-label muted">
          {d.paper} · 纵向
          <br />
          {width} × {height} mm
        </span>
        <label className="canvas-zoom">
          <select
            aria-label="纸面缩放"
            value={zoom}
            onChange={(e) => setZoom(e.target.value)}
          >
            <option value="fit">适合窗口</option>
            {!["fit", "0.5", "1", "1.5", "2", "3", "4"].includes(zoom) && (
              <option value={zoom}>{Math.round(Number(zoom) * 100)}%</option>
            )}
            <option value="0.5">50%</option>
            <option value="1">100%</option>
            <option value="1.5">150%</option>
            <option value="2">200%</option>
            <option value="3">300%</option>
            <option value="4">400%</option>
          </select>
        </label>{" "}
        <Button
          className="inspector-toggle"
          kind="ghost"
          aria-expanded={inspectorOpen}
          aria-controls="paper-inspector"
          onClick={() => setInspectorOpen((v) => !v)}
        >
          属性
        </Button>
        <Button
          kind="ghost"
          onClick={() => {
            setInspectorOpen(true);
            requestAnimationFrame(() => {
              const defaults =
                root.current?.querySelector<HTMLDetailsElement>(
                  ".editor-defaults",
                );
              if (defaults) {
                defaults.open = true;
                defaults.scrollIntoView({ block: "nearest" });
                defaults.querySelector<HTMLInputElement>("input")?.focus();
              }
            });
          }}
        >
          默认字号
        </Button>
        <div className="paper-coordinate-readout" aria-label="纸面坐标">
          <span className="paper-coordinate-value" title={cursorLabel}>
            <span>{cursorLabel.split(", ")[0]}, </span>
            <span>{cursorLabel.split(", ")[1]}</span>
          </span>
          <Button kind="ghost" aria-label="快捷键与帮助" onClick={onHelp}>
            帮助
          </Button>
        </div>
      </div>
      <div
        className={"canvas-columns " + (inspectorOpen ? "inspector-open" : "")}
      >
        <section
          className="page-preview"
          aria-label="纸面编辑器"
          tabIndex={-1}
          onKeyDown={(e) => {
            if (
              m.locked ||
              editing ||
              (e.target instanceof Element &&
                e.target.closest("input,textarea,select"))
            )
              return;
            if (e.key === "Escape") select();
          }}
        >
          <div className="paper-viewport">
            {penOutside && (
              <Button
                className="pen-locator"
                kind="ghost"
                aria-label="显示笔头位置"
                title={`${penObscured ? "笔头被属性面板遮挡" : "笔头在视野外"}：X ${penAnchor.x_mm} / Y ${penAnchor.y_mm} mm；只调整画布视图`}
                onClick={() => {
                  viewport.revealPoint(penAnchor.x_mm, penAnchor.y_mm);
                  selectPen();
                  if (window.matchMedia("(max-width: 650px)").matches)
                    setInspectorOpen(false);
                  requestAnimationFrame(() =>
                    paper.current
                      ?.querySelector<HTMLButtonElement>(".pen-anchor-marker")
                      ?.focus({ preventScroll: true }),
                  );
                }}
              >
                {penObscured ? "笔头被面板遮住" : "笔头在视野外"} · 显示笔头
              </Button>
            )}
            {measuring && !viewport.hand && (
              <MeasurementTool
                key={m.server.id}
                paper={paper}
                scale={scale}
                view={viewport.view}
                exit={() => setMeasuring(false)}
              />
            )}
            <div
              className={
                "single-paper-stage canvas-stage" +
                (viewport.hand ? " hand-tool" : "") +
                (viewport.panning ? " is-panning" : "")
              }
              ref={stage}
              onPointerMove={(e) => viewport.point(e.clientX, e.clientY)}
              onPointerLeave={viewport.clearCursor}
              onClick={(e) => {
                if (e.target === e.currentTarget) select();
              }}
            >
              <div
                ref={paper}
                className={
                  "single-paper canvas-paper " +
                  (errors.length ? "invalid" : "")
                }
                style={{
                  width: width * scale,
                  height: height * scale,
                  transform: `translate(${viewport.pan.x}px, ${viewport.pan.y}px)`,
                }}
                onClick={(e) => {
                  if (e.target === e.currentTarget) select();
                }}
              >
                {m.previewUrl ? (
                  <img
                    src={m.previewUrl}
                    alt="纸面真实笔画预览"
                    draggable={false}
                    style={{
                      left: inkBounds.left * scale,
                      top: inkBounds.top * scale,
                      width: inkBounds.width * scale,
                      height: inkBounds.height * scale,
                    }}
                  />
                ) : null}
                {m.previewUrl && (
                  <div
                    aria-hidden="true"
                    className="outside-paper-ink"
                    style={{
                      left: inkBounds.left * scale,
                      top: inkBounds.top * scale,
                      width: inkBounds.width * scale,
                      height: inkBounds.height * scale,
                      maskImage: `url(${m.previewUrl})`,
                      clipPath: `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${-inkBounds.left * scale}px ${-inkBounds.top * scale}px, ${-inkBounds.left * scale}px ${(height - inkBounds.top) * scale}px, ${(width - inkBounds.left) * scale}px ${(height - inkBounds.top) * scale}px, ${(width - inkBounds.left) * scale}px ${-inkBounds.top * scale}px, ${-inkBounds.left * scale}px ${-inkBounds.top * scale}px)`,
                    }}
                  />
                )}
                <PenAnchorMarker
                  key={m.server.id}
                  anchor={penAnchor}
                  bound={!!d.pen_anchor}
                  width={width}
                  height={height}
                  scale={scale}
                  selected={penSelected}
                  locked={m.locked}
                  select={selectPen}
                  change={(point) => m.change("pen_anchor", point)}
                />
                {d.elements.map((original) => {
                  const el = drag?.id === original.id ? drag : original,
                    isSelected =
                      selected === el.id || allSelected.includes(el.id),
                    invalid = errors.some((v) => v.element_id === el.id);
                  const isEditing = !m.locked && editing?.id === el.id;
                  return (
                    <div
                      key={el.id}
                      className={
                        "paper-element " +
                        (isSelected ? "selected " : "") +
                        (invalid ? "element-invalid" : "")
                      }
                      data-element-id={el.id}
                      style={{
                        left: el.x_mm * scale,
                        top: el.y_mm * scale,
                        width: el.width_mm * scale,
                        height: el.height_mm * scale,
                      }}
                    >
                      {el.type === "circuit" ? (
                        selected === el.id &&
                        circuitEditing === el.id &&
                        !m.locked ? (
                          <CircuitHits
                            element={el}
                            data={circuitRender.data}
                            scale={scale}
                            selected={circuitComponent}
                            select={setCircuitComponent}
                            change={m.replaceElement}
                            exit={() => setCircuitEditing(undefined)}
                          />
                        ) : (
                          <button
                            className="text-hit-target vector-hit-target"
                            disabled={m.locked}
                            aria-label={"电路图：" + el.name}
                            onClick={() => select(el.id)}
                            onDoubleClick={() => {
                              select(el.id);
                              setCircuitEditing(el.id);
                            }}
                          />
                        )
                      ) : el.type === "vector" ? (
                        <button
                          className="text-hit-target vector-hit-target"
                          disabled={m.locked}
                          aria-label={"矢量图：" + el.name}
                          onClick={() => select(el.id)}
                        />
                      ) : el.type === "text" ? (
                        isEditing ? (
                          <InlineEditor
                            key={el.id}
                            label="文本框内容"
                            value={el.text}
                            size={el.font_size_mm * scale}
                            begin={() => m.beginEdit(el.id)}
                            finish={() => finishText(el.id)}
                            composing={m.setComposing}
                            change={(text) => m.replaceText(el.id, text)}
                          />
                        ) : (
                          <button
                            className="text-hit-target"
                            disabled={m.locked}
                            aria-label={"文本框：" + (el.text || "空白")}
                            onClick={() => {
                              select(el.id);
                              setEditing({ id: el.id });
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                select(el.id);
                                setEditing({ id: el.id });
                              }
                            }}
                          >
                            {!el.text && <span>点击输入文字</span>}
                          </button>
                        )
                      ) : (
                        <div
                          className="paper-table"
                          role="grid"
                          aria-label="表格"
                          aria-rowcount={el.row_heights.length}
                          aria-colcount={el.column_widths.length}
                        >
                          {el.cells.map((c) => {
                            const b = cellBox(el, c),
                              selectedCell =
                                isSelected &&
                                cellSelection.some(
                                  (s) => s.row === c.row && s.col === c.col,
                                ),
                              editCell =
                                isEditing &&
                                editing?.row === c.row &&
                                editing?.col === c.col;
                            return (
                              <div
                                className={
                                  "paper-cell " +
                                  (selectedCell ? "cell-selected " : "") +
                                  (errors.some(
                                    (v) =>
                                      v.element_id === el.id &&
                                      v.row === c.row &&
                                      v.col === c.col,
                                  )
                                    ? "cell-invalid"
                                    : "")
                                }
                                role="row"
                                key={`${c.row}:${c.col}`}
                                style={{
                                  left: b.x * scale,
                                  top: b.y * scale,
                                  width: b.width * scale,
                                  height: b.height * scale,
                                }}
                              >
                                <div
                                  role="gridcell"
                                  className="cell-hit-target"
                                  aria-rowindex={c.row + 1}
                                  aria-colindex={c.col + 1}
                                  aria-rowspan={c.rowspan}
                                  aria-colspan={c.colspan}
                                  aria-selected={selectedCell}
                                  aria-label={`单元格 ${c.row + 1}行${c.col + 1}列${c.text ? "：" + c.text : ""}`}
                                  aria-disabled={m.locked}
                                  tabIndex={m.locked ? -1 : 0}
                                  onClick={(event) => {
                                    if (m.locked || editCell) return;
                                    const range =
                                      event.shiftKey || extendSelection;
                                    chooseCell(el, c, range);
                                    if (range) event.currentTarget.focus();
                                    else
                                      setEditing({
                                        id: el.id,
                                        row: c.row,
                                        col: c.col,
                                      });
                                  }}
                                  onKeyDown={(e) => {
                                    if (
                                      m.locked ||
                                      editCell ||
                                      e.nativeEvent.isComposing ||
                                      e.keyCode === 229
                                    )
                                      return;
                                    if (e.key === "Enter") {
                                      e.preventDefault();
                                      chooseCell(el, c, false);
                                      setEditing({
                                        id: el.id,
                                        row: c.row,
                                        col: c.col,
                                      });
                                    }
                                    const delta: Record<
                                      string,
                                      [number, number]
                                    > = {
                                      ArrowUp: [-1, 0],
                                      ArrowDown: [c.rowspan, 0],
                                      ArrowLeft: [0, -1],
                                      ArrowRight: [0, c.colspan],
                                    };
                                    if (delta[e.key]) {
                                      e.preventDefault();
                                      const [dr, dc] = delta[e.key],
                                        target = el.cells.find(
                                          (v) =>
                                            c.row + dr >= v.row &&
                                            c.row + dr < v.row + v.rowspan &&
                                            c.col + dc >= v.col &&
                                            c.col + dc < v.col + v.colspan,
                                        );
                                      if (target) {
                                        chooseCell(el, target, e.shiftKey);
                                        const root =
                                          e.currentTarget.closest(
                                            ".paper-table",
                                          );
                                        (
                                          root?.querySelector(
                                            `[aria-rowindex="${target.row + 1}"][aria-colindex="${target.col + 1}"]`,
                                          ) as HTMLElement
                                        )?.focus();
                                      }
                                    }
                                  }}
                                >
                                  {editCell && (
                                    <InlineEditor
                                      key={`${el.id}:${c.row}:${c.col}`}
                                      label={`单元格 ${c.row + 1}行${c.col + 1}列内容`}
                                      value={c.text}
                                      size={el.font_size_mm * scale}
                                      begin={() =>
                                        m.beginEdit(
                                          `${el.id}:${c.row}:${c.col}`,
                                        )
                                      }
                                      finish={() =>
                                        finishText(`${el.id}:${c.row}:${c.col}`)
                                      }
                                      composing={m.setComposing}
                                      change={(text) =>
                                        m.replaceText(el.id, text, c.row, c.col)
                                      }
                                    />
                                  )}
                                </div>
                              </div>
                            );
                          })}
                          {selected === el.id &&
                            !m.locked &&
                            (["row", "col"] as const).flatMap((axis) => {
                              const sizes =
                                axis === "row"
                                  ? el.row_heights
                                  : el.column_widths;
                              return sizes.slice(0, -1).map((_, i) => {
                                const pos =
                                  sizes
                                    .slice(0, i + 1)
                                    .reduce((a, b) => a + b, 0) * scale;
                                return (
                                  <button
                                    key={axis + i}
                                    className={"track-handle " + axis}
                                    aria-label={`调整第${i + 1}${axis === "row" ? "行高" : "列宽"}`}
                                    style={
                                      axis === "row"
                                        ? { top: pos }
                                        : { left: pos }
                                    }
                                    onPointerDown={(e) =>
                                      begin(e, original, axis, i)
                                    }
                                    {...dragProps}
                                  />
                                );
                              });
                            })}
                        </div>
                      )}
                      {selected === el.id && (
                        <>
                          <button
                            className="element-grip"
                            aria-label={"移动" + elementName(el)}
                            disabled={m.locked}
                            onPointerDown={(e) => begin(e, original, "move")}
                            {...dragProps}
                            onKeyDown={(e) => {
                              const delta: Record<string, [number, number]> = {
                                ArrowUp: [0, -1],
                                ArrowDown: [0, 1],
                                ArrowLeft: [-1, 0],
                                ArrowRight: [1, 0],
                              };
                              if (delta[e.key]) {
                                e.preventDefault();
                                e.stopPropagation();
                                const [dx, dy] = delta[e.key],
                                  step = e.shiftKey ? 1 : 0.1;
                                patch({
                                  x_mm: el.x_mm + dx * step,
                                  y_mm: el.y_mm + dy * step,
                                });
                              }
                            }}
                          >
                            ⠿ {elementName(el)}
                          </button>
                          <button
                            className="element-resize"
                            aria-label="调整元素大小"
                            disabled={m.locked}
                            onPointerDown={(e) => begin(e, original, "resize")}
                            {...dragProps}
                          />
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          {!inspectorOpen && (
            <div
              className="inline-preview-status"
              role={fontError || m.error || errors.length ? "alert" : "status"}
            >
              <p>{feedback}</p>
            </div>
          )}
        </section>
        <aside
          id="paper-inspector"
          className="single-page-inspector canvas-inspector"
          aria-label="纸面与元素设置"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setInspectorOpen(false);
              document
                .querySelector<HTMLButtonElement>(".inspector-toggle")
                ?.focus();
            }
          }}
        >
          <div className="inspector-content">
            <div className="inspector-identity">
              <h2>
                {penSelected
                  ? "笔头定位"
                  : selectedCount
                    ? `已选 ${selectedCount} 个元素`
                    : element
                      ? elementName(element)
                      : "纸面设置"}
              </h2>
              {selectedCount > 0 && (
                <p className="muted" role="status">
                  Backspace / Delete 删除选中元素，Esc 取消选择。
                </p>
              )}
              {table && (
                <p className="muted">
                  {table.row_heights.length} 行 × {table.column_widths.length}{" "}
                  列 · 已选 {chosenCells.length} 格
                </p>
              )}
            </div>
            <details open={!element}>
              <summary>
                纸面设置 <span className="muted">{d.paper} · 页边距</span>
              </summary>
              <fieldset key={m.inputEpoch} disabled={m.locked}>
                <label className="compact-field">
                  <span>纸张</span>
                  <select
                    aria-label="纸张"
                    value={d.paper}
                    onChange={(e) =>
                      m.change("paper", e.target.value as "A4" | "A5")
                    }
                  >
                    <option value="A4">A4 · 210 × 297 mm</option>
                    <option value="A5">A5 · 148 × 210 mm</option>
                  </select>
                </label>
                <NumberField
                  label="统一页边距"
                  value={d.margin_mm}
                  max={60}
                  change={(v) => m.change("margin_mm", v)}
                />
              </fieldset>
            </details>
            <DefaultFontSize
              defaults={m.defaults}
              expanded={!element && !penSelected}
            />
            {penSelected && (
              <fieldset key={`pen:${m.inputEpoch}`} disabled={m.locked}>
                <div className="property-heading">
                  <h3>笔头对应点</h3>
                  <span>纸面坐标</span>
                </div>
                <p className="muted">
                  {d.pen_anchor
                    ? "实际笔头保持不动。将标志放到内容中与笔头对应的位置，整份内容按此对位。"
                    : "此旧文档尚未绑定笔头，标记暂显示在纸面原点。拖动、输入坐标或重置到左上角后保存定位。"}
                </p>
                <div className="dimension-grid">
                  <NumberField
                    label="笔头 X"
                    value={penAnchor.x_mm}
                    min={-Infinity}
                    max={Infinity}
                    change={(value) =>
                      m.change("pen_anchor", { ...penAnchor, x_mm: value })
                    }
                  />
                  <NumberField
                    label="笔头 Y"
                    value={penAnchor.y_mm}
                    min={-Infinity}
                    max={Infinity}
                    change={(value) =>
                      m.change("pen_anchor", { ...penAnchor, y_mm: value })
                    }
                  />
                </div>
                <p className="muted">
                  拖动或输入坐标只修改定位。点击“开始书写”时读取实际笔头位置；抬笔收尾后回到该位置。
                </p>
                <Button
                  kind="ghost"
                  onClick={() => {
                    m.change("pen_anchor", { x_mm: 0, y_mm: 0 });
                    select();
                  }}
                >
                  重置到左上角
                </Button>
              </fieldset>
            )}
            {element ? (
              <>
                <fieldset
                  key={`${m.inputEpoch}:${element.id}:${activeCell?.row}:${activeCell?.col}`}
                  disabled={m.locked}
                >
                  <div className="property-heading">
                    <h3>位置与尺寸</h3>
                    <span>整{table ? "表" : "框"}</span>
                  </div>
                  <div className="dimension-grid position-fields">
                    {(
                      [
                        ["x_mm", "横向位置"],
                        ["y_mm", "纵向位置"],
                        ["width_mm", "宽度"],
                        ["height_mm", "高度"],
                      ] as const
                    ).map(([key, label]) => (
                      <NumberField
                        key={key}
                        label={label}
                        displayLabel={
                          {
                            x_mm: "X",
                            y_mm: "Y",
                            width_mm: "W",
                            height_mm: "H",
                          }[key]
                        }
                        value={element[key]}
                        max={
                          element.type === "circuit" &&
                          (key === "width_mm" || key === "height_mm")
                            ? (element[key] * 20) / element.scale
                            : Infinity
                        }
                        min={
                          key === "width_mm" || key === "height_mm"
                            ? element.type === "circuit"
                              ? (element[key] * 0.05) / element.scale
                              : element.type === "vector"
                                ? 0.001 *
                                  (element.lock_aspect
                                    ? Math.max(
                                        1,
                                        key === "width_mm"
                                          ? element.width_mm / element.height_mm
                                          : element.height_mm /
                                              element.width_mm,
                                      )
                                    : 1)
                                : 0.5
                            : -Infinity
                        }
                        change={(v) =>
                          key === "width_mm" || key === "height_mm"
                            ? m.replaceElement(
                                resizeElement(
                                  element,
                                  key === "width_mm" ? v : element.width_mm,
                                  key === "height_mm" ? v : element.height_mm,
                                ),
                              )
                            : patch({ [key]: v })
                        }
                      />
                    ))}
                  </div>
                  {element.type === "circuit" && (
                    <CircuitInspector
                      element={element}
                      editing={circuitEditing === element.id}
                      selected={circuitComponent}
                      data={circuitRender.data}
                      error={circuitRender.error}
                      retry={circuitRender.retry}
                      change={m.replaceElement}
                      enter={() => {
                        setCircuitEditing(element.id);
                        setCircuitComponent(
                          (v) => v ?? element.circuit.components[0]?.id,
                        );
                      }}
                      exit={() => setCircuitEditing(undefined)}
                      select={setCircuitComponent}
                      begin={m.beginEdit}
                      end={() => m.endEdit()}
                    />
                  )}
                  {element.type === "vector" && (
                    <>
                      <label className="compact-field vector-name">
                        <span>名称</span>
                        <input
                          type="text"
                          aria-label="矢量图名称"
                          value={element.name}
                          maxLength={120}
                          onChange={(e) => patch({ name: e.target.value })}
                        />
                      </label>
                      <label className="canvas-checkbox">
                        <input
                          type="checkbox"
                          checked={element.lock_aspect}
                          onChange={(e) =>
                            patch({ lock_aspect: e.target.checked })
                          }
                        />
                        锁定宽高比
                      </label>
                      <label className="compact-field">
                        <span>绘制模式</span>
                        <select
                          aria-label="绘制模式"
                          value={element.draw_mode ?? "outline"}
                          onChange={(e) =>
                            patch({
                              draw_mode: e.target.value as "outline" | "solid",
                            })
                          }
                        >
                          <option value="outline">轮廓</option>
                          <option
                            value="solid"
                            disabled={!element.fill_rules?.some(Boolean)}
                          >
                            实心填充
                          </option>
                        </select>
                      </label>
                      {!element.fill_rules?.some(Boolean) && (
                        <p className="muted">
                          没有填充区域；如需实心绘制，请重新导入带填充信息的
                          SVG。
                        </p>
                      )}
                      <NumberField
                        label="笔迹宽度"
                        value={element.pen_width_mm ?? 0.3}
                        min={0.05}
                        max={3}
                        step={0.05}
                        change={(v) => patch({ pen_width_mm: v })}
                      />
                      {element.draw_mode === "solid" && (
                        <>
                          <NumberField
                            label="填充间距"
                            value={element.fill_spacing_mm ?? 0.24}
                            min={0.05}
                            max={3}
                            step={0.01}
                            change={(v) => patch({ fill_spacing_mm: v })}
                          />
                          <NumberField
                            label="填充角度"
                            unit="°"
                            value={element.fill_angle_deg ?? 0}
                            min={-180}
                            max={180}
                            step={1}
                            change={(v) => patch({ fill_angle_deg: v })}
                          />
                          <p className="muted">
                            建议间距不超过笔迹宽度的
                            80%；过小的孔洞可能受实际笔宽影响。
                          </p>
                        </>
                      )}
                    </>
                  )}
                  {(element.type === "text" || element.type === "table") && (
                    <>
                      <div className="property-heading">
                        <h3>文字</h3>
                        <span>{table ? "当前表格" : "当前文本框"}</span>
                      </div>
                      <label className="compact-field font-field">
                        <span className="sr-only">字体</span>
                        <select
                          aria-label="字体"
                          value={element.font}
                          onChange={(e) => patch({ font: e.target.value })}
                        >
                          <option value="">
                            {noFonts ? "未找到书写字库" : "数据集默认字体"}
                          </option>
                          {fonts.data?.fonts.map((f) => (
                            <option
                              key={f.id}
                              value={f.id}
                              disabled={!f.available}
                            >
                              {f.label}
                            </option>
                          ))}
                        </select>
                        {fonts.error && (
                          <small>
                            字体列表读取失败{" "}
                            <Button kind="ghost" onClick={fonts.reload}>
                              重试
                            </Button>
                          </small>
                        )}
                      </label>
                      {noFonts && (
                        <p role="alert">
                          未找到书写字库，无法生成笔画或开始书写。请安装字体数据集或检查字体目录配置。
                          <Button kind="ghost" onClick={fonts.reload}>
                            刷新字体列表
                          </Button>
                        </p>
                      )}
                      <div className="dimension-grid font-fields">
                        {(
                          [
                            ["font_size_mm", "字号", 4, 40],
                            ["char_gap_mm", "字间距", 0, 20],
                            ["line_gap_mm", "行间距", 0, 30],
                          ] as const
                        ).map(([key, label, min, max]) => (
                          <NumberField
                            key={key}
                            label={label}
                            value={element[key]}
                            min={min}
                            max={max}
                            change={(v) => patch({ [key]: v })}
                          />
                        ))}
                      </div>
                      <HandwritingPanel
                        value={element.handwriting}
                        disabled={m.locked}
                        personalStats={personalGlyphs.data}
                        onChange={(handwriting) => patch({ handwriting })}
                      />
                    </>
                  )}
                  {element.type === "text" && (
                    <label className="compact-field">
                      <span>对齐</span>
                      <select
                        aria-label="文本对齐"
                        value={element.align}
                        onChange={(e) =>
                          patch({
                            align: e.target.value as
                              "left" | "center" | "right",
                          })
                        }
                      >
                        <option value="left">左对齐</option>
                        <option value="center">居中</option>
                        <option value="right">右对齐</option>
                      </select>
                    </label>
                  )}
                  {table && (
                    <div className="table-properties">
                      <div className="property-heading">
                        <h3>表格</h3>
                        <span>整表</span>
                      </div>
                      <div className="border-option">
                        <label className="canvas-checkbox">
                          <input
                            type="checkbox"
                            checked={table.draw_borders}
                            onChange={(e) =>
                              patch({ draw_borders: e.target.checked })
                            }
                          />
                          实际书写表格线
                        </label>
                        <Help label="表格框线说明">
                          默认书写框线。每段抬笔，从同一端点续画，保持实线；分段长度在参数设置中修改，默认
                          5 mm。
                        </Help>
                      </div>
                      <NumberField
                        label="单元格内边距"
                        displayLabel="内边距"
                        value={table.padding_mm}
                        max={10}
                        change={(v) => patch({ padding_mm: v })}
                      />
                      <div className="fit-actions">
                        <Button
                          disabled={
                            m.fitting || !!Object.keys(m.inputErrors).length
                          }
                          onClick={() => void m.fit(table.id)}
                        >
                          {m.fitting ? "正在计算…" : "自适应"}
                        </Button>
                        <Button
                          kind="ghost"
                          onClick={() => setFitHelp((v) => !v)}
                          aria-expanded={fitHelp}
                          aria-controls="fit-rules"
                        >
                          规则 ›
                        </Button>
                      </div>
                      <p className="muted" id="fit-rules">
                        {fitHelp
                          ? "保持外框，优先保留原布局和字号；放不下时调整行列，必要时缩小字号，最低 4 mm，不会放大。仅点击自适应时执行。"
                          : "固定外框，不放大字号 · 最低 4 mm"}
                      </p>
                      <div className="track-actions">
                        <span>行</span>
                        <Button onClick={() => track("row", false)}>
                          插入行
                        </Button>
                        <Button
                          kind="ghost"
                          disabled={table.row_heights.length === 1}
                          onClick={() => track("row", true)}
                        >
                          删除行
                        </Button>
                        <span>列</span>
                        <Button onClick={() => track("col", false)}>
                          插入列
                        </Button>
                        <Button
                          kind="ghost"
                          disabled={table.column_widths.length === 1}
                          onClick={() => track("col", true)}
                        >
                          删除列
                        </Button>
                      </div>
                      <div className="property-heading">
                        <h3>单元格</h3>
                        <span>当前选区</span>
                      </div>
                      {activeCell && (
                        <>
                          <div className="selection-summary">
                            <span>
                              第 {activeCell.row + 1} 行，第{" "}
                              {activeCell.col + 1} 列
                            </span>
                            <Button
                              kind="ghost"
                              aria-label="扩展单元格选区"
                              aria-pressed={extendSelection}
                              onClick={() => setExtendSelection((v) => !v)}
                            >
                              {extendSelection ? "结束扩展" : "扩展选区"}
                            </Button>
                          </div>
                          <div className="dimension-grid">
                            <NumberField
                              label="当前行高"
                              displayLabel="行高"
                              value={table.row_heights[activeCell.row]}
                              min={0.25}
                              max={
                                table.row_heights.length > 1
                                  ? table.row_heights[activeCell.row] +
                                    table.row_heights[
                                      activeCell.row ===
                                      table.row_heights.length - 1
                                        ? activeCell.row - 1
                                        : activeCell.row + 1
                                    ] -
                                    0.25
                                  : table.height_mm
                              }
                              disabled={table.row_heights.length === 1}
                              change={(v) => setTrack("row", activeCell.row, v)}
                            />
                            <NumberField
                              label="当前列宽"
                              displayLabel="列宽"
                              value={table.column_widths[activeCell.col]}
                              min={0.25}
                              max={
                                table.column_widths.length > 1
                                  ? table.column_widths[activeCell.col] +
                                    table.column_widths[
                                      activeCell.col ===
                                      table.column_widths.length - 1
                                        ? activeCell.col - 1
                                        : activeCell.col + 1
                                    ] -
                                    0.25
                                  : table.width_mm
                              }
                              disabled={table.column_widths.length === 1}
                              change={(v) => setTrack("col", activeCell.col, v)}
                            />
                          </div>
                          <div className="table-actions">
                            <Button
                              disabled={chosenCells.length < 2}
                              onClick={() =>
                                safe(() => {
                                  const next = mergeCells(table, chosenCells);
                                  m.replaceElement(next);
                                  setCellSelection([
                                    {
                                      row: Math.min(
                                        ...chosenCells.map((c) => c.row),
                                      ),
                                      col: Math.min(
                                        ...chosenCells.map((c) => c.col),
                                      ),
                                    },
                                  ]);
                                })
                              }
                            >
                              合并单元格
                            </Button>
                            <Button
                              disabled={
                                chosenCells.length !== 1 ||
                                (activeCell.rowspan === 1 &&
                                  activeCell.colspan === 1)
                              }
                              onClick={() =>
                                m.replaceElement(splitCell(table, activeCell))
                              }
                            >
                              拆分单元格
                            </Button>
                          </div>
                          {(
                            [
                              [
                                "align",
                                "水平对齐",
                                ["left", "center", "right"],
                                ["左对齐", "水平居中", "右对齐"],
                              ],
                              [
                                "valign",
                                "垂直对齐",
                                ["top", "center", "bottom"],
                                ["顶部对齐", "垂直居中", "底部对齐"],
                              ],
                            ] as const
                          ).map(([key, label, options, names]) => (
                            <div className="alignment-field" key={key}>
                              <span>{label}</span>
                              <AlignmentGroup
                                label={`单元格${label}`}
                                value={activeCell[key]}
                                change={(value) => updateCell({ [key]: value })}
                                options={options.map((value, index) => ({
                                  value,
                                  label: names[index],
                                  icon: `align-${key === "valign" && value === "center" ? "middle" : value}`,
                                }))}
                              />
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                  <div className="table-actions">
                    {(element.type === "text" || element.type === "table") && (
                      <Button
                        kind="ghost"
                        onClick={() => {
                          if (element.type === "text")
                            setEditing({ id: element.id });
                          else if (activeCell)
                            setEditing({
                              id: element.id,
                              row: activeCell.row,
                              col: activeCell.col,
                            });
                        }}
                        disabled={element.type === "table" && !activeCell}
                      >
                        编辑内容
                      </Button>
                    )}
                    <Button
                      kind="ghost"
                      onClick={() => {
                        m.change(
                          "elements",
                          d.elements.filter((e) => e.id !== element.id),
                        );
                        select();
                      }}
                    >
                      删除元素
                    </Button>
                  </div>
                </fieldset>
              </>
            ) : penSelected ? null : (
              <p className="muted inspector-empty">
                选择纸面上的文本框、表格、矢量图或电路，调整位置和尺寸。
              </p>
            )}
          </div>
          <div className="inspector-preview">
            <span className="muted" title={estimateHelp}>
              {m.error
                ? "预览失败"
                : !m.preview
                  ? "正在更新预览"
                  : m.preview.estimated_duration_seconds != null
                    ? `预计用时约 ${formatDuration(m.preview.estimated_duration_seconds)}`
                    : "预览已最新"}
            </span>
            <Button onClick={m.reload}>重新预览</Button>
          </div>
          <div
            className={
              "inline-preview-status " +
              (fontError || m.error || errors.length ? "invalid" : "")
            }
            role={fontError || m.error || errors.length ? "alert" : "status"}
          >
            <p>{feedback}</p>
          </div>
        </aside>
      </div>
      <input
        type="file"
        hidden
        ref={file}
        aria-label="文档文件"
        accept=".json,.txt"
        onChange={(e) => {
          const input = e.target.files?.[0];
          if (input) {
            select();
            void m.open(input);
          }
          e.target.value = "";
        }}
      />
      {stampPickerOpen && (
        <StampPickerDialog
          close={() => setStampPickerOpen(false)}
          onInsert={(stamp) => {
            const v = newVector(d, {
              name: stamp.name,
              paths: stamp.paths,
              width_mm: stamp.width_mm,
              height_mm: stamp.height_mm,
              draw_mode: "outline",
            });
            m.change("elements", [...d.elements, v]);
            select(v.id);
          }}
        />
      )}
      {snapDrawOpen && (
        <SnapDrawDialog
          close={() => setSnapDrawOpen(false)}
          onInsert={(imported) => {
            const v = newVector(d, {
              name: imported.name,
              paths: imported.paths,
              width_mm: imported.width_mm,
              height_mm: imported.height_mm,
              fill_rules: imported.fill_rules,
              draw_mode: imported.draw_mode,
            });
            m.change("elements", [...d.elements, v]);
            select(v.id);
          }}
        />
      )}
      {deletion && (
        <Dialog
          title="删除含文字的行列？"
          confirmLabel="确认删除"
          close={() => setDeletion(undefined)}
          confirm={async () =>
            safe(() => {
              m.replaceElement(
                changeTrack(
                  deletion.table,
                  deletion.axis,
                  deletion.index,
                  true,
                ),
              );
              setCellSelection([]);
            })
          }
        >
          所选行列包含文字。删除后可使用撤销恢复。
        </Dialog>
      )}
    </div>
  );
}
