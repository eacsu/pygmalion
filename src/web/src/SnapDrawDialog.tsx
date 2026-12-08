import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { api, type PhotoImportMode, type PhotoImportResult } from "./api";
import type { VectorElement } from "./canvas";
import { Button, Dialog, Notice } from "./ui";

interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const DEFAULT_CROP: CropBox = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };

const MODE_OPTIONS: {
  id: PhotoImportMode;
  label: string;
  hint: string;
}[] = [
  {
    id: "sketch",
    label: "纸稿单线",
    hint: "拍白纸手绘、简笔画、签名、印章（自动去阴影提取单线）",
  },
  {
    id: "contour",
    label: "实物轮廓",
    hint: "拍桌面摆件、玩偶、实物或照片（提取主体外轮廓线）",
  },
  {
    id: "silhouette",
    label: "剪影 / 徽章",
    hint: "拍黑白 Logo 或色块图案（支持写字机涂黑填充）",
  },
];

function cropToDataUrl(
  img: HTMLImageElement,
  crop: CropBox,
  maxDim = 960,
): string {
  const sx = Math.max(0, Math.round(crop.x * img.naturalWidth));
  const sy = Math.max(0, Math.round(crop.y * img.naturalHeight));
  const sw = Math.max(
    16,
    Math.min(img.naturalWidth - sx, Math.round(crop.w * img.naturalWidth)),
  );
  const sh = Math.max(
    16,
    Math.min(img.naturalHeight - sy, Math.round(crop.h * img.naturalHeight)),
  );
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(16, Math.round(sw * scale));
  canvas.height = Math.max(16, Math.round(sh * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器画布不可用");
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.92);
}

function renderTransformedSource(
  source: HTMLVideoElement | HTMLImageElement,
  srcW: number,
  srcH: number,
  rotation: number,
  mirror: boolean,
  maxDim = 1440,
): string {
  const rotated = rotation % 180 !== 0;
  const outW = rotated ? srcH : srcW;
  const outH = rotated ? srcW : srcH;
  const scale = Math.min(1, maxDim / Math.max(outW, outH));
  const cw = Math.max(32, Math.round(outW * scale));
  const ch = Math.max(32, Math.round(outH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("浏览器画布不可用");
  ctx.translate(cw / 2, ch / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  if (mirror) ctx.scale(-1, 1);
  const drawW = Math.round(srcW * scale);
  const drawH = Math.round(srcH * scale);
  ctx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
  return canvas.toDataURL("image/jpeg", 0.93);
}

export function SnapDrawDialog({
  close,
  onInsert,
}: {
  close: () => void;
  onInsert: (element: VectorElement) => void;
}) {
  const [step, setStep] = useState<"camera" | "edit">("camera");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState("");
  const [camRefreshKey, setCamRefreshKey] = useState(0);
  const [camStatus, setCamStatus] = useState<"idle" | "loading" | "ready" | "error">(
    "idle",
  );
  const [camError, setCamError] = useState("");
  const [rotation, setRotation] = useState(0);
  const [mirror, setMirror] = useState(false);

  const [capturedUrl, setCapturedUrl] = useState("");
  const [crop, setCrop] = useState<CropBox>(DEFAULT_CROP);
  const [mode, setMode] = useState<PhotoImportMode>("sketch");
  const [detail, setDetail] = useState(0.55);
  const [simplify, setSimplify] = useState(0.35);
  const [minLength, setMinLength] = useState(0.25);
  const [invert, setInvert] = useState(false);
  const [widthMm, setWidthMm] = useState(90);
  const [name, setName] = useState("实拍线稿");

  const [result, setResult] = useState<PhotoImportResult | null>(null);
  const [vecBusy, setVecBusy] = useState(false);
  const [vecError, setVecError] = useState("");

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cropStageRef = useRef<HTMLDivElement>(null);
  const capturedImgRef = useRef<HTMLImageElement | null>(null);
  const seqRef = useRef(0);

  // 拖拽裁切框状态
  const dragRef = useRef<{
    kind: "move" | "nw" | "ne" | "sw" | "se";
    startX: number;
    startY: number;
    origin: CropBox;
  } | null>(null);

  // 启动/切换摄像头（仅在 camera 步骤保持开启，离开即释放，避免 Pocket 3 持续发热）
  useEffect(() => {
    if (step !== "camera") return;
    let cancelled = false;
    const stopStream = () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
        streamRef.current = null;
      }
      if (videoRef.current) videoRef.current.srcObject = null;
    };

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamStatus("error");
        setCamError(
          "当前浏览器地址无法直接调用摄像头（请用 http://127.0.0.1:8080 打开，或点击下方「从电脑选图」）。",
        );
        return;
      }
      setCamStatus("loading");
      setCamError("");
      stopStream();
      try {
        const videoConstraints: MediaTrackConstraints = deviceId
          ? {
              deviceId: { exact: deviceId },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            }
          : {
              width: { ideal: 1920 },
              height: { ideal: 1080 },
            };
        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });
        if (cancelled) {
          for (const t of stream.getTracks()) t.stop();
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setCamStatus("ready");

        // 获得权限后枚举完整设备名，若检测到 DJI / Pocket 3 且尚未手动选择，则自动切过去
        const all = await navigator.mediaDevices.enumerateDevices();
        if (cancelled) return;
        const cams = all.filter((d) => d.kind === "videoinput");
        setDevices(cams);
        if (!deviceId && cams.length > 0) {
          const dji = cams.find((c) => /dji|pocket|osmo/i.test(c.label));
          const activeId =
            stream.getVideoTracks()[0]?.getSettings().deviceId || "";
          if (dji && dji.deviceId && dji.deviceId !== activeId) {
            setDeviceId(dji.deviceId);
          } else if (activeId) {
            setDeviceId(activeId);
          }
        }
      } catch (err) {
        if (cancelled) return;
        setCamStatus("error");
        const msg = err instanceof Error ? err.message : "无法打开摄像头";
        setCamError(
          `未能打开摄像头（${msg}）。请确认 Pocket 3 已通过数据线连电脑并切换到「网络摄像头 / Webcam」模式，或直接点「从电脑选图」。`,
        );
      }
    };

    void start();
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [step, deviceId, camRefreshKey]);

  // 编辑阶段：防抖自动调用后端矢量化预览
  useEffect(() => {
    if (step !== "edit" || !capturedUrl) return;
    let cancelled = false;
    const seq = ++seqRef.current;

    const timer = window.setTimeout(() => {
      const run = async () => {
        setVecBusy(true);
        setVecError("");
        try {
          let img = capturedImgRef.current;
          if (!img || img.src !== capturedUrl) {
            img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const el = new Image();
              el.onload = () => resolve(el);
              el.onerror = () => reject(new Error("读取拍摄画面失败"));
              el.src = capturedUrl;
            });
            capturedImgRef.current = img;
          }
          if (cancelled || seq !== seqRef.current) return;
          const croppedDataUrl = cropToDataUrl(img, crop);
          const data = await api<PhotoImportResult>("/api/v1/imports/photo", {
            image_data_url: croppedDataUrl,
            name: name.trim() || "实拍线稿",
            mode,
            detail,
            simplify,
            min_length: minLength,
            invert,
            width_mm: widthMm,
          });
          if (cancelled || seq !== seqRef.current) return;
          setResult(data);
        } catch (err) {
          if (cancelled || seq !== seqRef.current) return;
          setResult(null);
          setVecError(err instanceof Error ? err.message : "线稿提取失败");
        } finally {
          if (!cancelled && seq === seqRef.current) setVecBusy(false);
        }
      };
      void run();
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [step, capturedUrl, crop, mode, detail, simplify, minLength, invert, widthMm, name]);

  function snapFrame() {
    const video = videoRef.current;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return;
    try {
      const url = renderTransformedSource(
        video,
        video.videoWidth,
        video.videoHeight,
        rotation,
        mirror,
      );
      setCapturedUrl(url);
      setCrop(DEFAULT_CROP);
      setResult(null);
      setStep("edit");
    } catch (err) {
      setCamError(err instanceof Error ? err.message : "抓拍失败");
    }
  }

  function onFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") return;
      const img = new Image();
      img.onload = () => {
        try {
          const url = renderTransformedSource(
            img,
            img.naturalWidth,
            img.naturalHeight,
            0,
            false,
          );
          setCapturedUrl(url);
          setCrop({ x: 0.04, y: 0.04, w: 0.92, h: 0.92 });
          setName(file.name.replace(/\.[^.]+$/, "").slice(0, 40) || "实拍线稿");
          setResult(null);
          setStep("edit");
        } catch (err) {
          setCamError(err instanceof Error ? err.message : "读取图片失败");
        }
      };
      img.onerror = () => setCamError("无法解析所选图片文件");
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }

  function startCropDrag(
    kind: "move" | "nw" | "ne" | "sw" | "se",
    e: ReactPointerEvent<HTMLElement>,
  ) {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      kind,
      startX: e.clientX,
      startY: e.clientY,
      origin: { ...crop },
    };
  }

  function moveCropDrag(e: ReactPointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    const stage = cropStageRef.current;
    if (!drag || !stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dx = (e.clientX - drag.startX) / rect.width;
    const dy = (e.clientY - drag.startY) / rect.height;
    const o = drag.origin;
    const minSize = 0.08;
    if (drag.kind === "move") {
      setCrop({
        x: Math.max(0, Math.min(1 - o.w, o.x + dx)),
        y: Math.max(0, Math.min(1 - o.h, o.y + dy)),
        w: o.w,
        h: o.h,
      });
      return;
    }
    let left = o.x;
    let right = o.x + o.w;
    let top = o.y;
    let bottom = o.y + o.h;
    if (drag.kind === "nw" || drag.kind === "sw") {
      left = Math.max(0, Math.min(right - minSize, o.x + dx));
    }
    if (drag.kind === "ne" || drag.kind === "se") {
      right = Math.min(1, Math.max(left + minSize, o.x + o.w + dx));
    }
    if (drag.kind === "nw" || drag.kind === "ne") {
      top = Math.max(0, Math.min(bottom - minSize, o.y + dy));
    }
    if (drag.kind === "sw" || drag.kind === "se") {
      bottom = Math.min(1, Math.max(top + minSize, o.y + o.h + dy));
    }
    setCrop({ x: left, y: top, w: right - left, h: bottom - top });
  }

  function endCropDrag() {
    dragRef.current = null;
  }

  const previewTransform = `rotate(${rotation}deg)${mirror ? " scaleX(-1)" : ""}`;

  return (
    <Dialog
      title={step === "camera" ? "一拍即画 · 实时取景" : "一拍即画 · 裁切与线稿预览"}
      close={close}
      confirmLabel={step === "edit" ? "插入画布" : "关闭"}
      confirm={async () => {
        if (step === "edit") {
          if (!result) {
            throw new Error(vecError || "正在提取线稿，请稍候");
          }
          onInsert(result.element);
        }
      }}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={onFileSelected}
      />

      {step === "camera" && (
        <div className="snap-dialog">
          <div className="snap-cam-toolbar">
            <label className="compact-field snap-device-select">
              <span>摄像头设备</span>
              <select
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
                disabled={!devices.length}
              >
                {!devices.length && <option value="">等待检测摄像头…</option>}
                {devices.map((d, i) => (
                  <option key={d.deviceId || i} value={d.deviceId}>
                    {d.label || `摄像头 ${i + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <Button
              kind="ghost"
              onClick={() => setCamRefreshKey((k) => k + 1)}
            >
              刷新设备
            </Button>
            <Button
              kind="ghost"
              onClick={() => fileInputRef.current?.click()}
            >
              从电脑选图
            </Button>
          </div>

          {camError && <Notice error>{camError}</Notice>}

          <div className="snap-viewfinder">
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="snap-video"
              style={{ transform: previewTransform }}
            />
            {camStatus === "loading" && (
              <div className="snap-overlay-msg">正在连接摄像头…</div>
            )}
            {camStatus === "ready" && (
              <div className="snap-guide-frame" aria-hidden="true" />
            )}
          </div>

          <div className="snap-cam-actions">
            <div className="snap-cam-left">
              <Button
                kind="ghost"
                onClick={() => setRotation((r) => (r + 90) % 360)}
              >
                旋转 90°（{rotation}°）
              </Button>
              <Button
                kind="ghost"
                onClick={() => setMirror((v) => !v)}
              >
                {mirror ? "取消镜像" : "水平镜像"}
              </Button>
            </div>
            <Button
              kind="primary"
              disabled={camStatus !== "ready"}
              onClick={snapFrame}
            >
              定格拍照
            </Button>
          </div>

          <small className="muted">
            使用大疆 Pocket 3 时：用 USB-C 线连电脑并在机身屏幕选择「网络摄像头 / Webcam」，将白纸手绘稿或实物置于画面中央，点击「定格拍照」即可。
          </small>
        </div>
      )}

      {step === "edit" && (
        <div className="snap-dialog snap-edit-dialog">
          <div className="snap-edit-topbar">
            <div className="snap-mode-group" role="group" aria-label="线稿提取模式">
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`hw-preset-btn ${mode === opt.id ? "active" : ""}`}
                  onClick={() => setMode(opt.id)}
                  title={opt.hint}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <div className="snap-edit-top-actions">
              <Button
                kind="ghost"
                onClick={() => setCrop({ x: 0.02, y: 0.02, w: 0.96, h: 0.96 })}
              >
                选全图
              </Button>
              <Button
                kind="ghost"
                onClick={() => fileInputRef.current?.click()}
              >
                换本地图
              </Button>
              <Button
                kind="ghost"
                onClick={() => {
                  setStep("camera");
                  setResult(null);
                  setVecError("");
                }}
              >
                重新拍摄
              </Button>
            </div>
          </div>

          <small className="muted">
            {MODE_OPTIONS.find((m) => m.id === mode)?.hint}
          </small>

          <div className="snap-compare-grid">
            <div className="snap-pane">
              <div className="snap-pane-head">
                <strong>1. 拖拽框选要画的区域</strong>
                <span>避开桌边和杂物</span>
              </div>
              <div className="snap-crop-outer">
                <div ref={cropStageRef} className="snap-crop-stage">
                  <img
                    src={capturedUrl}
                    alt="拍摄原图"
                    draggable={false}
                    className="snap-crop-img"
                  />
                  <div
                    className="snap-crop-box"
                    style={{
                      left: `${crop.x * 100}%`,
                      top: `${crop.y * 100}%`,
                      width: `${crop.w * 100}%`,
                      height: `${crop.h * 100}%`,
                    }}
                    onPointerDown={(e) => startCropDrag("move", e)}
                    onPointerMove={moveCropDrag}
                    onPointerUp={endCropDrag}
                    onPointerCancel={endCropDrag}
                  >
                    {(["nw", "ne", "sw", "se"] as const).map((corner) => (
                      <span
                        key={corner}
                        className={`snap-crop-handle ${corner}`}
                        onPointerDown={(e) => startCropDrag(corner, e)}
                        onPointerMove={moveCropDrag}
                        onPointerUp={endCropDrag}
                        onPointerCancel={endCropDrag}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="snap-pane">
              <div className="snap-pane-head">
                <strong>2. 写字机矢量线稿预览</strong>
                <span>
                  {vecBusy
                    ? "提取中…"
                    : result
                      ? `共 ${result.stroke_count} 笔 · ${result.element.width_mm} × ${result.element.height_mm} mm`
                      : "等待生成"}
                </span>
              </div>
              <div className="snap-preview-paper">
                {result ? (
                  <svg
                    viewBox="-0.04 -0.04 1.08 1.08"
                    preserveAspectRatio="xMidYMid meet"
                    className="snap-preview-svg"
                  >
                    {result.element.paths.map((d, idx) => (
                      <path
                        key={idx}
                        d={d}
                        fill={
                          mode === "silhouette"
                            ? "color-mix(in srgb, currentColor 22%, transparent)"
                            : "none"
                        }
                        fillRule="evenodd"
                        stroke="currentColor"
                        strokeWidth="1.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </svg>
                ) : (
                  <div className="snap-preview-empty">
                    {vecBusy ? "正在分析图片并生成单线轨迹…" : vecError || "暂无预览"}
                  </div>
                )}
              </div>
              {result && (result.trimmed || result.stroke_count > 300) && (
                <small className="snap-warn-text">
                  {result.trimmed
                    ? "画面细节极多，已自动保留最主要的 800 条笔画；建议调高「碎点过滤」或缩小裁切框。"
                    : "当前笔画较多（超过 300 笔），适当调高「碎点过滤」或「线条简化」会让书写更快更清爽。"}
                </small>
              )}
              {vecError && result && (
                <small className="error-text">{vecError}</small>
              )}
            </div>
          </div>

          <div className="snap-controls-grid">
            <label className="hw-slider">
              <div className="hw-slider-head">
                <span>细节程度</span>
                <strong>{Math.round(detail * 100)}%</strong>
              </div>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={detail}
                onChange={(e) => setDetail(Number(e.target.value))}
              />
            </label>

            <label className="hw-slider">
              <div className="hw-slider-head">
                <span>线条简化（更顺滑）</span>
                <strong>{Math.round(simplify * 100)}%</strong>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={simplify}
                onChange={(e) => setSimplify(Number(e.target.value))}
              />
            </label>

            <label className="hw-slider">
              <div className="hw-slider-head">
                <span>碎点过滤（少抬笔）</span>
                <strong>{Math.round(minLength * 100)}%</strong>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={minLength}
                onChange={(e) => setMinLength(Number(e.target.value))}
              />
            </label>
          </div>

          <div className="snap-meta-row">
            <label className="compact-field">
              <span>名称</span>
              <input
                type="text"
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="compact-field">
              <span>插入宽 (mm)</span>
              <input
                type="number"
                min={15}
                max={190}
                step={5}
                value={widthMm}
                onChange={(e) =>
                  setWidthMm(
                    Math.max(15, Math.min(190, Number(e.target.value) || 90)),
                  )
                }
              />
            </label>
            <label className="canvas-checkbox snap-invert-check">
              <input
                type="checkbox"
                checked={invert}
                onChange={(e) => setInvert(e.target.checked)}
              />
              反色（深色背景拍浅色物体）
            </label>
          </div>
        </div>
      )}
    </Dialog>
  );
}
