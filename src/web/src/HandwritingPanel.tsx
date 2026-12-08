import { Button } from "./ui";
import { navigate } from "./navigation";
import {
  HANDWRITING_PRESETS,
  defaultHandwriting,
  type HandwritingPreset,
  type HandwritingStyle,
} from "./canvas";
import type { PersonalGlyphList } from "./api";

export function HandwritingPanel({
  value,
  disabled,
  personalStats,
  onChange,
}: {
  value?: HandwritingStyle;
  disabled?: boolean;
  personalStats?: PersonalGlyphList;
  onChange: (next: HandwritingStyle) => void;
}) {
  const hw: HandwritingStyle = { ...defaultHandwriting, ...value };
  const update = (patch: Partial<HandwritingStyle>) =>
    onChange({ ...hw, ...patch });

  const applyPreset = (key: Exclude<HandwritingPreset, "custom">) => {
    onChange({
      ...hw,
      ...HANDWRITING_PRESETS[key].values,
      enabled: true,
    });
  };

  const uniqueChars = personalStats?.unique_chars ?? 0;
  const totalVariants = personalStats?.total_variants ?? 0;

  return (
    <div className="handwriting-panel">
      <div className="property-heading">
        <h3>手写质感</h3>
        <span>动力学 v2</span>
      </div>

      <label className="canvas-checkbox hw-toggle">
        <input
          type="checkbox"
          disabled={disabled}
          checked={hw.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
        />
        开启拟人手写（变宽字距 · 手腕漂移 · 牵丝）
      </label>

      {hw.enabled && (
        <div className="hw-controls">
          <div className="hw-presets" role="group" aria-label="手写风格预设">
            {(
              Object.keys(HANDWRITING_PRESETS) as Exclude<
                HandwritingPreset,
                "custom"
              >[]
            ).map((key) => (
              <button
                key={key}
                type="button"
                disabled={disabled}
                className={`hw-preset-btn ${hw.preset === key ? "active" : ""}`}
                onClick={() => applyPreset(key)}
              >
                {HANDWRITING_PRESETS[key].label}
              </button>
            ))}
          </div>

          <div className="hw-slider-list">
            <label className="hw-slider">
              <div className="hw-slider-head">
                <span>自然抖动</span>
                <strong>{hw.intensity.toFixed(2)}×</strong>
              </div>
              <input
                type="range"
                min={0}
                max={2.2}
                step={0.05}
                disabled={disabled}
                value={hw.intensity}
                onChange={(e) =>
                  update({
                    preset: "custom",
                    intensity: Number(e.target.value),
                  })
                }
              />
            </label>

            <label className="hw-slider">
              <div className="hw-slider-head">
                <span>字距紧凑</span>
                <strong>{Math.round(hw.compactness * 100)}%</strong>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                disabled={disabled}
                value={hw.compactness}
                onChange={(e) =>
                  update({
                    preset: "custom",
                    compactness: Number(e.target.value),
                  })
                }
              />
            </label>

            <label className="hw-slider">
              <div className="hw-slider-head">
                <span>行基线漂移</span>
                <strong>{hw.line_drift.toFixed(2)}</strong>
              </div>
              <input
                type="range"
                min={0}
                max={1.8}
                step={0.05}
                disabled={disabled}
                value={hw.line_drift}
                onChange={(e) =>
                  update({
                    preset: "custom",
                    line_drift: Number(e.target.value),
                  })
                }
              />
            </label>

            <label className="hw-slider">
              <div className="hw-slider-head">
                <span>连笔牵丝</span>
                <strong>{Math.round(hw.ligature_rate * 100)}%</strong>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                disabled={disabled}
                value={hw.ligature_rate}
                onChange={(e) =>
                  update({
                    preset: "custom",
                    ligature_rate: Number(e.target.value),
                  })
                }
              />
            </label>

            <label className="hw-slider">
              <div className="hw-slider-head">
                <span>倾斜角度</span>
                <strong>
                  {hw.slant_deg > 0 ? `+${hw.slant_deg.toFixed(1)}°` : `${hw.slant_deg.toFixed(1)}°`}
                </strong>
              </div>
              <input
                type="range"
                min={-12}
                max={12}
                step={0.5}
                disabled={disabled}
                value={hw.slant_deg}
                onChange={(e) =>
                  update({
                    preset: "custom",
                    slant_deg: Number(e.target.value),
                  })
                }
              />
            </label>
          </div>

          <div className="hw-seed-row">
            <label className="hw-seed-field">
              <span>笔迹种子</span>
              <input
                type="number"
                min={0}
                max={999999}
                disabled={disabled}
                value={hw.seed}
                onChange={(e) => {
                  const n = Math.max(
                    0,
                    Math.min(999999, Math.floor(Number(e.target.value) || 0)),
                  );
                  update({ seed: n });
                }}
              />
            </label>
            <Button
              kind="ghost"
              disabled={disabled}
              onClick={() =>
                update({ seed: Math.floor(Math.random() * 99999) + 1 })
              }
            >
              换一份笔迹
            </Button>
          </div>
        </div>
      )}

      <div className="hw-personal-box">
        <label className="canvas-checkbox">
          <input
            type="checkbox"
            disabled={disabled}
            checked={hw.use_personal_glyphs}
            onChange={(e) => update({ use_personal_glyphs: e.target.checked })}
          />
          优先使用个人真迹（已录 {uniqueChars} 字 / {totalVariants} 变体）
        </label>
        <div className="hw-personal-meta">
          <small>未录制的字自动回退所选字库，多变体自动轮换。</small>
          <Button
            kind="ghost"
            onClick={() => navigate("/capture")}
          >
            打开采集板
          </Button>
        </div>
      </div>
    </div>
  );
}
