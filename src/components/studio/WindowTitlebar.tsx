import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowLeft,
  Cloud,
  CloudCheck,
  CloudOff,
  FolderCheck,
  CloudAlert,
  House,
  PanelLeft,
  RefreshCw,
  Settings2,
  WandSparkles,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { SyncView } from "@/features/gallery/sync/state";
import { cn } from "@/lib/utils";

interface WindowTitlebarProps {
  sidebarCollapsed: boolean;
  pinned: boolean;
  agent: boolean;
  agentTools?: ReactNode;
  onAgentHome?: () => void;
  previewControl?: React.ReactNode;
  workName?: string;
  onAgent: () => void;
  onSync: () => void;
  onSettings?: () => void;
  pending: boolean;
  syncOpen: boolean;
  syncPhase: SyncView["phase"];
  homeMode: boolean;
  onToggleSidebar: () => void;
  onToggleHome: () => void;
}


export function WindowTitlebar({
  sidebarCollapsed,
  pinned,
  agent,
  agentTools,
  onAgentHome,
  previewControl,
  workName,
  onAgent,
  onSync,
  onSettings,
  pending,
  syncOpen,
  syncPhase,
  homeMode,
  onToggleSidebar,
  onToggleHome,
}: WindowTitlebarProps) {
  const syncing = syncPhase === "checking" || syncPhase === "running";
  const SyncIcon = {
    off: Cloud,
    checking: RefreshCw,
    running: RefreshCw,
    current: CloudCheck,
    folder: FolderCheck,
    offline: CloudOff,
    attention: CloudAlert,
  }[syncPhase];
  const [maximized, setMaximized] = useState(false);
  const inLibrary = !homeMode && !agent;
  const sidebarPinned = inLibrary && pinned;
  const sidebarLabel = sidebarPinned ? "取消固定左侧导航" : "固定左侧导航";

  useEffect(() => {
    if (!isTauri()) return;
    const appWindow = getCurrentWindow();
    let active = true;

    const syncMaximized = () => {
      void appWindow
        .isMaximized()
        .then((value) => {
          if (active) setMaximized(value);
        })
        .catch(() => undefined);
    };

    syncMaximized();
    let unlisten: (() => void) | undefined;
    void appWindow
      .onResized(syncMaximized)
      .then((fn) => {
        if (active) unlisten = fn;
        else fn();
      })
      .catch(() => undefined);

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const minimizeWindow = () => {
    if (!isTauri()) return;
    void getCurrentWindow()
      .minimize()
      .catch(() => undefined);
  };

  const toggleMaximizeWindow = () => {
    if (!isTauri()) return;
    void getCurrentWindow()
      .toggleMaximize()
      .then(() => getCurrentWindow().isMaximized())
      .then(setMaximized)
      .catch(() => undefined);
  };

  const closeWindow = () => {
    if (!isTauri()) return;
    void getCurrentWindow()
      .close()
      .catch(() => undefined);
  };

  return (
    <header className="studio-titlebar" data-tauri-drag-region>
      {!homeMode && <div className="studio-titlebar-left">
        {agent && (
          <>
            <button type="button" className="titlebar-tool-btn" aria-label={onAgentHome ? "返回 Agent 首页" : "画廊"} title={onAgentHome ? "返回 Agent 首页" : "返回画廊"} onClick={onAgentHome ?? onAgent}>
              <ArrowLeft size={16} />
            </button>
            <h1 aria-label="Agent">{agentTools}</h1>
          </>
        )}
        <button
          hidden={agent}
          type="button"
          className={cn("titlebar-tool-btn", sidebarPinned && "is-active")}
          onClick={onToggleSidebar}
          aria-controls="library-navigation"
          aria-pressed={sidebarPinned}
          aria-expanded={inLibrary && !sidebarCollapsed}
          aria-label={sidebarLabel}
          title={sidebarLabel}
        >
          <PanelLeft size={15} strokeWidth={1.65} aria-hidden="true" />
        </button>
        <button
          type="button"
          hidden={agent}
          className="titlebar-tool-btn"
          onClick={onToggleHome}
          aria-label="欢迎页"
          title="欢迎页"
        >
          <House size={15} strokeWidth={1.65} aria-hidden="true" />
        </button>
      </div>}

      <div
        className="studio-titlebar-drag"
        data-tauri-drag-region
      />

      {agent && workName && <span className="agent-work-name" title={workName}>{workName}</span>}
      <div className="studio-titlebar-right">
        {agent && previewControl}
        {inLibrary && <>
        <button
          className={cn(
            "titlebar-tool-btn",
            (syncOpen || pending || syncPhase === "attention") && "is-active",
          )}
          aria-expanded={syncOpen}
          aria-haspopup="dialog"
          aria-label="同步设置"
          title="同步设置"
          onClick={onSync}
        >
          <SyncIcon size={16} className={syncing ? "sync-spin" : undefined} />
        </button>
        <button className="studio-agent-link" onClick={onAgent}>
          <WandSparkles size={15} />Agent
        </button>
        </>}

        {agent && onSettings && <button type="button" className="titlebar-tool-btn" aria-haspopup="dialog"
          aria-label="设置" title="设置" onClick={onSettings}>
          <Settings2 size={16} aria-hidden="true" />
        </button>}
        <div className="win-controls" role="group" aria-label="窗口控制">
          <button
            type="button"
            className="win-control-btn"
            onClick={minimizeWindow}
            aria-label="最小化"
            title="最小化"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0 5H10" stroke="currentColor" strokeWidth="1" />
            </svg>
          </button>
          <button
            type="button"
            className="win-control-btn"
            onClick={toggleMaximizeWindow}
            aria-label={maximized ? "还原" : "最大化"}
            title={maximized ? "还原" : "最大化"}
          >
            {maximized ? (
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path
                  d="M2.5 2.5V0.5H9.5V7.5H7.5M0.5 2.5H7.5V9.5H0.5Z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1"
                />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <rect
                  x="0.5"
                  y="0.5"
                  width="9"
                  height="9"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1"
                />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="win-control-btn is-close"
            onClick={closeWindow}
            aria-label="关闭"
            title="关闭"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path
                d="M1 1L9 9M9 1L1 9"
                stroke="currentColor"
                strokeWidth="1"
                strokeLinecap="square"
              />
            </svg>
          </button>
        </div>
      </div>
    </header>
  );
}
