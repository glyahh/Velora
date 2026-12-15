import { invoke, isTauri } from "@tauri-apps/api/core";
import { Download, History } from "lucide-react";
import { useEffect, useState } from "react";
import { reportFailure, reportSuccess } from "@/components/studio/StudioNotice";

export function Backup() {
  const [busy, setBusy] = useState<"backup" | "restore" | null>(null);
  const [usage, setUsage] = useState<number>();
  useEffect(() => {
    if (isTauri()) void invoke<number>("library_usage").then(setUsage, () => setUsage(undefined));
  }, []);
  if (!isTauri()) return null;

  async function run(action: "backup" | "restore") {
    if (busy) return;
    setBusy(action);
    try {
      if (action === "backup") {
        reportSuccess("已导出到下载目录", await invoke<string>("backup_library"));
      } else {
        const changed = await invoke<number>("restore_library");
        if (changed) window.location.reload();
      }
    } catch (error) {
      reportFailure("操作失败", error);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="gallery-view-switch" role="group" aria-label="本机备份" aria-busy={!!busy}>
      {typeof usage === "number" && (
        <span className="view-switch-btn" title="本机素材库与素材包占用空间">
          {(usage / 1048576).toFixed(1)} MiB
        </span>
      )}
      <button type="button" className="view-switch-btn" disabled={!!busy}
        title="将素材、草稿与偏好备份到下载目录，压缩包未加密" onClick={() => void run("backup")}>
        <Download size={15} aria-hidden="true" />{busy === "backup" ? "备份中" : "备份"}
      </button>
      <button type="button" className="view-switch-btn" disabled={!!busy}
        title="从备份补齐缺失项目，保留本机已有内容" onClick={() => void run("restore")}>
        <History size={15} aria-hidden="true" />{busy === "restore" ? "恢复中" : "恢复"}
      </button>
    </div>
  );
}
