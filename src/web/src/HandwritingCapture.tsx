import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  api,
  request,
  useResource,
  type PersonalGlyph,
  type PersonalGlyphList,
  type PersonalStamp,
  type PersonalStampList,
  type ServiceInfo,
} from "./api";
import { navigate } from "./navigation";
import { generateQrMatrix } from "./qrcode";
import { Button, Dialog, Heading, Notice } from "./ui";

const CHAR_PACKS = [
  {
    id: "top50",
    label: "高频 50 字（覆盖约 35% 日常文本）",
    chars:
      "的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面",
  },
  {
    id: "top100",
    label: "常用 50 字（二）",
    chars:
      "而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把",
  },
  {
    id: "num_punct",
    label: "数字与常用符号（含 Ω μ）",
    chars: "0123456789，。、？！：；（）+-=×÷%Ωμ",
  },
  {
    id: "latin",
    label: "常用英文字母",
    chars: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
  },
] as const;

type DrawPoint = [number, number];
type DrawStroke = DrawPoint[];

function QrSvg({ text }: { text: string }) {
  const matrix = useMemo(() => {
    try {
      return generateQrMatrix(text);
    } catch {
      return null;
    }
  }, [text]);
  if (!matrix) return <p className="muted">链接过长，请直接复制下方地址。</p>;
  const n = matrix.length;
  const quiet = 3;
  const total = n + quiet * 2;
  const rects: string[] = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r][c]) {
        rects.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return (
    <svg
      viewBox={`0 0 ${total} ${total}`}
      className="qr-svg"
      role="img"
      aria-label={`扫码访问 ${text}`}
    >
      <rect width={total} height={total} fill="#ffffff" />
      <path d={rects.join("")} fill="#111111" />
    </svg>
  );
}

function StrokePad({
  strokes,
  onChange,
  aspectRatio = 1,
  guideChar,
  showGrid = true,
  disabled = false,
}: {
  strokes: DrawStroke[];
  onChange: (next: DrawStroke[]) => void;
  aspectRatio?: number;
  guideChar?: string;
  showGrid?: boolean;
  disabled?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeRef = useRef<DrawStroke | null>(null);
  const strokesRef = useRef<DrawStroke[]>(strokes);

  const paint = (list: DrawStroke[], live: DrawStroke | null) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const w = rect.width;
    const h = rect.height;

    if (showGrid) {
      // 米字格参考线
      ctx.save();
      ctx.strokeStyle = "rgba(180, 120, 110, 0.28)";
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w / 2, h);
      ctx.moveTo(0, h / 2);
      ctx.lineTo(w, h / 2);
      ctx.moveTo(0, 0);
      ctx.lineTo(w, h);
      ctx.moveTo(w, 0);
      ctx.lineTo(0, h);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = "rgba(180, 120, 110, 0.22)";
      const inset = Math.min(w, h) * 0.08;
      ctx.strokeRect(inset, inset, w - inset * 2, h - inset * 2);
      ctx.restore();
    }

    if (guideChar) {
      ctx.save();
      ctx.fillStyle = "rgba(128, 128, 128, 0.14)";
      ctx.font = `${Math.round(Math.min(w, h) * 0.72)}px "Noto Sans SC", serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(guideChar, w / 2, h / 2 + Math.min(w, h) * 0.03);
      ctx.restore();
    }

    const drawList = live ? [...list, live] : list;
    ctx.save();
    const ink =
      getComputedStyle(canvas).getPropertyValue("--paper-ink").trim() ||
      "#252a2a";
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(2.4, Math.min(w, h) * 0.012);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const pl of drawList) {
      if (!pl.length) continue;
      ctx.beginPath();
      if (pl.length === 1) {
        ctx.arc(pl[0][0] * w, pl[0][1] * h, ctx.lineWidth * 0.45, 0, Math.PI * 2);
        ctx.fillStyle = ink;
        ctx.fill();
        continue;
      }
      ctx.moveTo(pl[0][0] * w, pl[0][1] * h);
      for (let i = 1; i < pl.length; i++) {
        ctx.lineTo(pl[i][0] * w, pl[i][1] * h);
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  useEffect(() => {
    strokesRef.current = strokes;
    paint(strokes, activeRef.current);
  });

  const toNorm = (e: ReactPointerEvent<HTMLCanvasElement>): DrawPoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return [Number(x.toFixed(4)), Number(y.toFixed(4))];
  };

  const handleDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = toNorm(e);
    activeRef.current = [pt];
    paint(strokesRef.current, activeRef.current);
  };

  const handleMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!activeRef.current) return;
    e.preventDefault();
    const pt = toNorm(e);
    const last = activeRef.current[activeRef.current.length - 1];
    if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 0.004) {
      activeRef.current.push(pt);
      paint(strokesRef.current, activeRef.current);
    }
  };

  const finishStroke = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!activeRef.current) return;
    e.preventDefault();
    const finished = activeRef.current;
    activeRef.current = null;
    if (finished.length) {
      onChange([...strokesRef.current, finished]);
    }
  };

  return (
    <div
      className="capture-pad-wrap"
      style={{ aspectRatio: String(aspectRatio) }}
    >
      <canvas
        ref={canvasRef}
        className="capture-pad-canvas"
        aria-label="手写轨迹采集画板"
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
      />
    </div>
  );
}

function GlyphMiniSvg({ strokes }: { strokes: number[][][] }) {
  return (
    <svg viewBox="-0.56 -0.56 1.12 1.12" className="glyph-mini-svg">
      {strokes.map((pl, idx) => (
        <polyline
          key={idx}
          fill="none"
          stroke="currentColor"
          strokeWidth="0.045"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={pl.map(([x, y]) => `${x},${y}`).join(" ")}
        />
      ))}
    </svg>
  );
}

export function HandwritingCapture({
  notify,
}: {
  notify: (text: string, error?: boolean) => void;
}) {
  const initialTab =
    new URLSearchParams(window.location.search).get("tab") === "stamps"
      ? "stamps"
      : "glyphs";
  const [tab, setTab] = useState<"glyphs" | "stamps">(initialTab);
  const [qrOpen, setQrOpen] = useState(false);

  const serviceInfo = useResource<ServiceInfo>("/api/v1/service");
  const glyphsRes = useResource<PersonalGlyphList>("/api/v1/personal/glyphs");
  const stampsRes = useResource<PersonalStampList>("/api/v1/personal/stamps");

  // --- 高频字采集状态 ---
  const [packId, setPackId] = useState<string>("top50");
  const [customChars, setCustomChars] = useState("");
  const [charList, setCharList] = useState<string[]>(() =>
    Array.from(CHAR_PACKS[0].chars),
  );
  const [charIdx, setCharIdx] = useState(0);
  const [showGuide, setShowGuide] = useState(true);
  const [glyphStrokes, setGlyphStrokes] = useState<DrawStroke[]>([]);
  const [savingGlyph, setSavingGlyph] = useState(false);

  // --- 签名/手绘标记状态 ---
  const [stampKind, setStampKind] = useState<"signature" | "doodle">(
    "signature",
  );
  const [stampName, setStampName] = useState("我的签名");
  const [stampWidthMm, setStampWidthMm] = useState(35);
  const [stampStrokes, setStampStrokes] = useState<DrawStroke[]>([]);
  const [savingStamp, setSavingStamp] = useState(false);

  const currentChar = charList[charIdx] || "的";
  const glyphByChar = useMemo(() => {
    const map = new Map<string, PersonalGlyph[]>();
    for (const g of glyphsRes.data?.glyphs ?? []) {
      const arr = map.get(g.char) || [];
      arr.push(g);
      map.set(g.char, arr);
    }
    return map;
  }, [glyphsRes.data]);

  const currentVariants = glyphByChar.get(currentChar) || [];

  const [selectedUrlIdx, setSelectedUrlIdx] = useState(0);
  const lanUrls = useMemo(() => {
    const base = serviceInfo.data?.urls ?? [];
    if (base.length) return base.map((u) => `${u.replace(/\/$/, "")}/capture`);
    return [`${window.location.origin}/capture`];
  }, [serviceInfo.data]);
  const qrUrl = lanUrls[selectedUrlIdx] || lanUrls[0];

  async function saveCurrentGlyph(advance: boolean) {
    if (!glyphStrokes.length) {
      notify("请先在米字格里写下笔画再保存", true);
      return;
    }
    setSavingGlyph(true);
    try {
      await api<PersonalGlyph>("/api/v1/personal/glyphs", {
        char: currentChar,
        strokes: glyphStrokes,
      });
      setGlyphStrokes([]);
      glyphsRes.reload();
      notify(
        advance
          ? `已保存「${currentChar}」，切换到下一个字`
          : `已为「${currentChar}」新增一个真迹变体`,
      );
      if (advance && charIdx < charList.length - 1) {
        setCharIdx((idx) => idx + 1);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : "保存字形失败", true);
    } finally {
      setSavingGlyph(false);
    }
  }

  async function removeGlyphVariant(id: string) {
    try {
      await request(
        `/api/v1/personal/glyphs/${encodeURIComponent(id)}`,
        "DELETE",
      );
      glyphsRes.reload();
      notify("已删除该字形变体");
    } catch (err) {
      notify(err instanceof Error ? err.message : "删除失败", true);
    }
  }

  async function saveCurrentStamp() {
    if (!stampStrokes.length) {
      notify("请先在画板里书写签名或手绘标记", true);
      return;
    }
    const trimmed = stampName.trim();
    if (!trimmed) {
      notify("请填写签名或标记的名称", true);
      return;
    }
    setSavingStamp(true);
    try {
      const aspect = stampKind === "signature" ? 2.6 : 1.0;
      await api<PersonalStamp>("/api/v1/personal/stamps", {
        name: trimmed,
        kind: stampKind,
        strokes: stampStrokes,
        width_mm: stampWidthMm,
        aspect_ratio: aspect,
      });
      setStampStrokes([]);
      stampsRes.reload();
      notify(`已保存「${trimmed}」，可在工作台一键插入`);
    } catch (err) {
      notify(err instanceof Error ? err.message : "保存签名失败", true);
    } finally {
      setSavingStamp(false);
    }
  }

  async function removeStamp(id: string) {
    try {
      await request(
        `/api/v1/personal/stamps/${encodeURIComponent(id)}`,
        "DELETE",
      );
      stampsRes.reload();
      notify("已删除该签名/标记");
    } catch (err) {
      notify(err instanceof Error ? err.message : "删除失败", true);
    }
  }

  return (
    <div className="capture-page">
      <Heading
        title="个人真迹采集板"
        action={
          <div className="capture-head-actions">
            <Button kind="ghost" onClick={() => setQrOpen(true)}>
              手机 / iPad 扫码采集
            </Button>
            <Button kind="primary" onClick={() => navigate("/")}>
              返回书写工作台
            </Button>
          </div>
        }
      >
        录制你的真实笔顺轨迹：高频字自动以多变体覆盖写字机字库，签名与手绘标记可在工作台一键落款。
      </Heading>

      <div className="capture-tabs" role="tablist" aria-label="采集模式">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "glyphs"}
          className={`capture-tab ${tab === "glyphs" ? "active" : ""}`}
          onClick={() => setTab("glyphs")}
        >
          高频字补丁库（已录 {glyphsRes.data?.unique_chars ?? 0} 字 /{" "}
          {glyphsRes.data?.total_variants ?? 0} 变体）
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "stamps"}
          className={`capture-tab ${tab === "stamps" ? "active" : ""}`}
          onClick={() => setTab("stamps")}
        >
          签名与手绘标记（已存 {stampsRes.data?.stamps.length ?? 0} 个）
        </button>
      </div>

      {tab === "glyphs" && (
        <div className="capture-grid">
          <section className="capture-panel">
            <div className="capture-toolbar">
              <select
                aria-label="字表预设"
                value={packId}
                onChange={(e) => {
                  const id = e.target.value;
                  setPackId(id);
                  const found = CHAR_PACKS.find((p) => p.id === id);
                  if (found) {
                    setCharList(Array.from(found.chars));
                    setCharIdx(0);
                    setGlyphStrokes([]);
                  }
                }}
              >
                {CHAR_PACKS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
                <option value="custom">自定义字表</option>
              </select>

              <div className="capture-custom-row">
                <input
                  type="text"
                  placeholder="输入任意汉字（如姓名、常用词、Ω μ）"
                  value={customChars}
                  onChange={(e) => setCustomChars(e.target.value)}
                />
                <Button
                  kind="ghost"
                  onClick={() => {
                    const chars = Array.from(customChars).filter(
                      (c) => !/\s/.test(c),
                    );
                    const unique = Array.from(new Set(chars));
                    if (!unique.length) {
                      notify("请输入至少一个非空白字符", true);
                      return;
                    }
                    setPackId("custom");
                    setCharList(unique);
                    setCharIdx(0);
                    setGlyphStrokes([]);
                  }}
                >
                  载入字表
                </Button>
              </div>
            </div>

            <div className="capture-char-header">
              <div className="capture-char-title">
                <span className="capture-big-char">{currentChar}</span>
                <div>
                  <strong>
                    第 {charIdx + 1} / {charList.length} 字
                  </strong>
                  <small className="muted">
                    当前已录 {currentVariants.length} 个变体（高频字建议录 2–3
                    遍，排版自动轮换）
                  </small>
                </div>
              </div>
              <label className="canvas-checkbox">
                <input
                  type="checkbox"
                  checked={showGuide}
                  onChange={(e) => setShowGuide(e.target.checked)}
                />
                显示字形底影
              </label>
            </div>

            <div className="capture-square-stage">
              <StrokePad
                strokes={glyphStrokes}
                onChange={setGlyphStrokes}
                aspectRatio={1}
                guideChar={showGuide ? currentChar : undefined}
                showGrid
                disabled={savingGlyph}
              />
            </div>

            <div className="capture-pad-actions">
              <Button
                kind="ghost"
                disabled={!glyphStrokes.length || savingGlyph}
                onClick={() => setGlyphStrokes((s) => s.slice(0, -1))}
              >
                撤销一笔
              </Button>
              <Button
                kind="ghost"
                disabled={!glyphStrokes.length || savingGlyph}
                onClick={() => setGlyphStrokes([])}
              >
                清空重写
              </Button>
              <Button
                kind="ghost"
                disabled={!glyphStrokes.length || savingGlyph}
                onClick={() => void saveCurrentGlyph(false)}
              >
                保存并再录一变体
              </Button>
              <Button
                kind="primary"
                disabled={!glyphStrokes.length || savingGlyph}
                onClick={() => void saveCurrentGlyph(true)}
              >
                {savingGlyph ? "保存中…" : "保存并下一个"}
              </Button>
            </div>

            {currentVariants.length > 0 && (
              <div className="capture-variants">
                <h4>「{currentChar}」已录变体（{currentVariants.length}）</h4>
                <div className="variant-strip">
                  {currentVariants.map((v, i) => (
                    <div key={v.id} className="variant-card">
                      <GlyphMiniSvg strokes={v.strokes} />
                      <div className="variant-foot">
                        <span>变体 {i + 1}</span>
                        <button
                          type="button"
                          className="link-danger"
                          onClick={() => void removeGlyphVariant(v.id)}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          <aside className="capture-sidebar">
            <div className="capture-sidebar-head">
              <h3>当前字表进度</h3>
              <small className="muted">点选任意字跳转采集</small>
            </div>
            <div className="char-chip-grid">
              {charList.map((ch, idx) => {
                const count = glyphByChar.get(ch)?.length ?? 0;
                return (
                  <button
                    key={`${ch}-${idx}`}
                    type="button"
                    className={`char-chip ${idx === charIdx ? "current" : ""} ${count > 0 ? "recorded" : ""}`}
                    onClick={() => {
                      setCharIdx(idx);
                      setGlyphStrokes([]);
                    }}
                    title={count > 0 ? `已录 ${count} 个变体` : "未录制"}
                  >
                    <span>{ch}</span>
                    {count > 0 && <em>{count}</em>}
                  </button>
                );
              })}
            </div>

            {glyphByChar.size > 0 && (
              <div className="capture-recorded-summary">
                <h4>全部已录字库（{glyphByChar.size} 字）</h4>
                <div className="recorded-mini-list">
                  {Array.from(glyphByChar.entries()).map(([ch, list]) => (
                    <button
                      key={ch}
                      type="button"
                      className="recorded-pill"
                      onClick={() => {
                        const existing = charList.indexOf(ch);
                        if (existing >= 0) {
                          setCharIdx(existing);
                        } else {
                          setPackId("custom");
                          setCharList([ch, ...charList]);
                          setCharIdx(0);
                        }
                        setGlyphStrokes([]);
                      }}
                    >
                      {ch} ×{list.length}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {tab === "stamps" && (
        <div className="capture-grid">
          <section className="capture-panel">
            <div className="stamp-form-row">
              <div className="hw-presets" role="group" aria-label="签名或标记类型">
                <button
                  type="button"
                  className={`hw-preset-btn ${stampKind === "signature" ? "active" : ""}`}
                  onClick={() => {
                    setStampKind("signature");
                    setStampWidthMm(35);
                    if (stampName === "手绘标记") setStampName("我的签名");
                    setStampStrokes([]);
                  }}
                >
                  签名 / 落款（宽画板）
                </button>
                <button
                  type="button"
                  className={`hw-preset-btn ${stampKind === "doodle" ? "active" : ""}`}
                  onClick={() => {
                    setStampKind("doodle");
                    setStampWidthMm(15);
                    if (stampName === "我的签名") setStampName("手绘标记");
                    setStampStrokes([]);
                  }}
                >
                  手绘标记（方画板）
                </button>
              </div>
              <div className="stamp-inputs">
                <label className="compact-field">
                  <span>名称</span>
                  <input
                    type="text"
                    maxLength={60}
                    value={stampName}
                    onChange={(e) => setStampName(e.target.value)}
                    placeholder="例如：张三落款 / 波浪线 / 五角星"
                  />
                </label>
                <label className="compact-field">
                  <span>默认宽 (mm)</span>
                  <input
                    type="number"
                    min={5}
                    max={180}
                    step={1}
                    value={stampWidthMm}
                    onChange={(e) =>
                      setStampWidthMm(
                        Math.max(5, Math.min(180, Number(e.target.value) || 35)),
                      )
                    }
                  />
                </label>
              </div>
            </div>

            <div
              className={
                stampKind === "signature"
                  ? "capture-wide-stage"
                  : "capture-square-stage"
              }
            >
              <StrokePad
                strokes={stampStrokes}
                onChange={setStampStrokes}
                aspectRatio={stampKind === "signature" ? 2.6 : 1.0}
                showGrid={stampKind === "doodle"}
                disabled={savingStamp}
              />
            </div>

            <div className="capture-pad-actions">
              <Button
                kind="ghost"
                disabled={!stampStrokes.length || savingStamp}
                onClick={() => setStampStrokes((s) => s.slice(0, -1))}
              >
                撤销一笔
              </Button>
              <Button
                kind="ghost"
                disabled={!stampStrokes.length || savingStamp}
                onClick={() => setStampStrokes([])}
              >
                清空重写
              </Button>
              <Button
                kind="primary"
                disabled={!stampStrokes.length || savingStamp}
                onClick={() => void saveCurrentStamp()}
              >
                {savingStamp ? "保存中…" : "保存到个人签名库"}
              </Button>
            </div>
          </section>

          <aside className="capture-sidebar">
            <div className="capture-sidebar-head">
              <h3>已保存签名与标记</h3>
              <small className="muted">回工作台点「插入签名/标记」即可使用</small>
            </div>
            {!(stampsRes.data?.stamps.length ?? 0) && (
              <p className="muted">还没有保存任何签名或标记。</p>
            )}
            <div className="stamp-sidebar-list">
              {stampsRes.data?.stamps.map((stamp) => (
                <div key={stamp.id} className="stamp-mini-card">
                  <svg
                    viewBox="-0.06 -0.06 1.12 1.12"
                    preserveAspectRatio="xMidYMid meet"
                    className="stamp-svg"
                  >
                    {stamp.paths.map((d, idx) => (
                      <path
                        key={idx}
                        d={d}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="0.032"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </svg>
                  <div className="stamp-mini-foot">
                    <div>
                      <strong>{stamp.name}</strong>
                      <small className="muted">
                        {stamp.width_mm} × {stamp.height_mm} mm
                      </small>
                    </div>
                    <button
                      type="button"
                      className="link-danger"
                      onClick={() => void removeStamp(stamp.id)}
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </aside>
        </div>
      )}

      {qrOpen && (
        <Dialog
          title="手机 / iPad 扫码采集真迹"
          close={() => setQrOpen(false)}
          confirmLabel="关闭"
          confirm={async () => {}}
        >
          <div className="qr-modal-body">
            <Notice>
              请确保手机/iPad 与本电脑连接在<strong>同一个 Wi-Fi / 热点</strong>
              ，并且服务是以局域网可访问方式启动（例如{" "}
              <code>poetry run app serve --host 0.0.0.0</code>）。
            </Notice>
            {lanUrls.length > 1 && (
              <label className="compact-field">
                <span>选择局域网地址</span>
                <select
                  value={selectedUrlIdx}
                  onChange={(e) => setSelectedUrlIdx(Number(e.target.value))}
                >
                  {lanUrls.map((u, i) => (
                    <option key={u} value={i}>
                      {u}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="qr-box">
              <QrSvg text={qrUrl} />
              <code className="qr-url">{qrUrl}</code>
            </div>
            <small className="muted">
              手机或 iPad 扫码打开后，每保存一个字或签名都会实时同步到电脑本地的{" "}
              <code>data/poems.db</code>，在电脑工作台刷新或开启「优先使用个人真迹」即可直接使用。
            </small>
          </div>
        </Dialog>
      )}
    </div>
  );
}
