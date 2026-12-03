import { useRef, useState } from "react";
import { useResource } from "./api";
import { blank } from "./canvas";
import { Button, Dialog, ResourceState } from "./ui";
import type { useWorkbench } from "./useWorkbench";
import { navigate } from "./navigation";

type Summary = {
  id: string;
  name: string;
  revision: number;
  element_count: number;
  updated_at: string;
};
export function DocumentLibrary({
  model,
  close,
}: {
  model: ReturnType<typeof useWorkbench>;
  close: () => void;
}) {
  const listing = useResource<{ data: Summary[] }>(
    "/api/v1/documents?limit=200",
  );
  const [opening, setOpening] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirming, setConfirming] = useState<Summary | null>(null);
  const [error, setError] = useState<string>();
  const file = useRef<HTMLInputElement>(null);
  const busy = opening || deleting;
  return (
    <Dialog
      title="实例文档库"
      close={close}
      confirmLabel="关闭"
      confirm={async () => {}}
    >
      <p className="muted">
        所有访问此实例的客户端共享此文档库。文档保存在服务端数据库，每份文档独立保存。
      </p>
      <ResourceState
        loading={listing.loading}
        error={listing.error}
        retry={listing.reload}
      />
      {error && (
        <p role="alert" className="error-text">
          {error}
        </p>
      )}
      {confirming && (
        <p className="muted" role="status">
          确认永久删除「{confirming.name || "未命名文档"}
          」？删除后无法恢复，不影响已提交的书写任务。
        </p>
      )}
      <div className="document-library" aria-label="服务端文档列表">
        {listing.data?.data.map((item) => (
          <div className="document-library-row" key={item.id}>
            <div className="document-library-info">
              <Button
                kind="ghost"
                disabled={busy}
                onClick={async () => {
                  setOpening(true);
                  setConfirming(null);
                  setError(undefined);
                  try {
                    await model.server.open(item.id);
                    navigate("/" + window.location.search);
                    close();
                  } catch (err) {
                    setError(
                      err instanceof Error ? err.message : "打开文档失败",
                    );
                  } finally {
                    setOpening(false);
                  }
                }}
              >
                {item.name || "未命名文档"}
                {item.id === model.server.id ? " · 当前" : ""}
              </Button>
              <small className="muted">
                版本 {item.revision} · {item.element_count} 个元素 ·{" "}
                {new Date(item.updated_at).toLocaleString()}
              </small>
            </div>
            <div className="document-library-actions">
              {confirming?.id === item.id ? (
                <>
                  <Button
                    kind="danger"
                    disabled={deleting}
                    onClick={async () => {
                      setDeleting(true);
                      setError(undefined);
                      try {
                        await model.server.remove(
                          item.id,
                          structuredClone(blank),
                        );
                        setConfirming(null);
                        listing.reload();
                        model.notify(
                          `已删除文档：${item.name || "未命名文档"}`,
                        );
                      } catch (err) {
                        setError(
                          err instanceof Error ? err.message : "删除文档失败",
                        );
                      } finally {
                        setDeleting(false);
                      }
                    }}
                  >
                    {deleting ? "删除中…" : "确认删除"}
                  </Button>
                  <Button
                    kind="ghost"
                    disabled={deleting}
                    onClick={() => setConfirming(null)}
                  >
                    取消
                  </Button>
                </>
              ) : (
                <Button
                  kind="ghost"
                  aria-label={`删除文档：${item.name || "未命名文档"}`}
                  disabled={busy}
                  onClick={() => {
                    setError(undefined);
                    setConfirming(item);
                  }}
                >
                  删除
                </Button>
              )}
            </div>
          </div>
        ))}
        {listing.data?.data.length === 0 && <p>暂无文档，可新建或导入文件。</p>}
      </div>
      <p className="muted">
        显示最近 200 份文档。旧的本机文件可导入为新的服务端文档。
      </p>
      <Button disabled={busy} onClick={() => file.current?.click()}>
        导入文件
      </Button>
      <input
        ref={file}
        type="file"
        hidden
        accept=".json,.txt"
        aria-label="导入文档文件"
        onChange={async (event) => {
          const input = event.target.files?.[0];
          event.target.value = "";
          if (input) {
            await model.open(input);
            navigate("/" + window.location.search);
            close();
          }
        }}
      />
    </Dialog>
  );
}
