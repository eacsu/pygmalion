import { useState } from "react";
import {
  request,
  useResource,
  type PersonalStamp,
  type PersonalStampList,
} from "./api";
import { navigate } from "./navigation";
import { Button, Dialog } from "./ui";

export function StampPickerDialog({
  close,
  onInsert,
}: {
  close: () => void;
  onInsert: (stamp: PersonalStamp) => void;
}) {
  const stampsRes = useResource<PersonalStampList>("/api/v1/personal/stamps");
  const [actionError, setActionError] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const stamps = stampsRes.data?.stamps ?? [];
  const loading = stampsRes.loading && !stampsRes.data;
  const error = actionError || stampsRes.error || "";

  async function remove(id: string) {
    setDeletingId(id);
    setActionError("");
    try {
      await request(`/api/v1/personal/stamps/${encodeURIComponent(id)}`, "DELETE");
      stampsRes.reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <Dialog
      title="个人签名与手绘标记"
      close={close}
      confirmLabel="关闭"
      confirm={async () => {}}
    >
      <div className="stamp-dialog">
        <div className="stamp-dialog-bar">
          <small className="muted">
            点击任一签名或标记即可直接插入画布并自由缩放拖动。
          </small>
          <Button
            kind="primary"
            onClick={() => {
              close();
              navigate("/capture?tab=stamps");
            }}
          >
            去采集新签名/标记
          </Button>
        </div>

        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}
        {loading && <p className="muted">正在读取个人签名库…</p>}
        {!loading && !stamps.length && (
          <div className="capture-empty-box">
            <p>还没有录制的签名或手绘标记。</p>
            <small className="muted">
              可在电脑上直接手写，或用手机/iPad 扫码用触控笔采集。
            </small>
          </div>
        )}

        <div className="stamp-grid">
          {stamps.map((stamp) => (
            <div key={stamp.id} className="stamp-card">
              <button
                type="button"
                className="stamp-preview-btn"
                onClick={() => {
                  onInsert(stamp);
                  close();
                }}
              >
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
                <div className="stamp-meta">
                  <strong>{stamp.name}</strong>
                  <span>
                    {stamp.kind === "signature" ? "签名/落款" : "手绘标记"} ·{" "}
                    {stamp.width_mm} × {stamp.height_mm} mm
                  </span>
                </div>
              </button>
              <Button
                kind="ghost"
                disabled={deletingId === stamp.id}
                onClick={() => void remove(stamp.id)}
              >
                {deletingId === stamp.id ? "删除中…" : "删除"}
              </Button>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}
