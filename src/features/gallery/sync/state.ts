import { reportFailure } from "@/components/studio/StudioNotice";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";

export const services = {
  onedrive: "OneDrive",
  notion: "Notion",
  github: "GitHub",
  folder: "自定义文件夹",
};

export type Provider = keyof typeof services;
export type Plan = {
  id: string;
  provider: Provider;
  label: string;
  upload: number;
  download: number;
  same: number;
  conflicts: number;
  blocked: number;
  changes?: { action: string; name: string; reason: string }[];
};

type VersionInfo = {
  local: boolean;
  name: string;
  trashed: boolean;
  edited: string | null;
  cover: string | null;
  package: string | null;
};

type Progress = Pick<SyncView, "epoch" | "seq" | "completed"> & {
  offset: number;
  patch: SyncView["items"];
};

export type SyncView = {
  provider: Provider | null;
  label: string;
  enabled: boolean;
  phase: "off" | "checking" | "running" | "current" | "folder" | "offline" | "attention";
  completed: number;
  total: number;
  items: {
    id: string;
    name: string;
    state: "queued" | "transferring" | "verified" | "blocked" | "conflict";
    message: string;
    versions?: VersionInfo[];
  }[];
  lastSync: string | null;
  libraryVersion?: number;
  retryAt?: number | null;
  error: string;
  epoch: number;
  seq: number;
};

const initial: SyncView = {
  provider: null,
  label: "",
  enabled: false,
  phase: "off",
  completed: 0,
  total: 0,
  items: [],
  lastSync: null,
  error: "",
  epoch: -1,
  seq: -1,
};

export function useSync(reload: () => Promise<unknown>, reportLocal: (e: unknown) => void, report: (e: unknown) => void) {
  const [view, setView] = useState(initial);
  const latest = useRef(initial);
  const loadedVersion = useRef(0);
  const accept = useCallback(
    (next: SyncView) => {
      const previous = latest.current;
      if (
        !next ||
        next.epoch < previous.epoch ||
        (next.epoch === previous.epoch && next.seq <= previous.seq)
      )
        return;
      latest.current = next;
      setView(next);
      if (next.phase === "attention" || next.phase === "offline") {
        const detail = next.error || next.items.find((row) => row.state === "blocked")?.message;
        if (detail && (previous.seq !== next.seq - 1 || previous.phase !== next.phase || previous.error !== next.error))
          reportFailure(next.phase === "offline" ? "等待联网" : "同步未完成", detail);
      }
      if (
        next.phase !== "checking" &&
        next.phase !== "running" &&
        (next.libraryVersion === undefined
          ? previous.epoch !== -1 || next.phase !== "off"
          : loadedVersion.current !== next.libraryVersion)
      ) {
        loadedVersion.current = next.libraryVersion ?? 0;
        void reload().catch((error) => {
          if (loadedVersion.current === next.libraryVersion) loadedVersion.current = -1;
          reportLocal(error);
        });
      }
    },
    [reload, reportLocal],
  );
  const read = useCallback(async () => {
    if (isTauri()) accept(await invoke<SyncView>("read_sync"));
  }, [accept]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const subscription = listen<SyncView | Progress>("sync-status", ({ payload }) => {
      if (!active) return;
      if (!("patch" in payload)) return accept(payload);
      const current = latest.current;
      if (payload.epoch < current.epoch || (payload.epoch === current.epoch && payload.seq <= current.seq)) return;
      if (payload.epoch !== current.epoch || payload.seq !== current.seq + 1 || current.phase !== "running") {
        void read().catch(report);
        return;
      }
      const items = current.items.slice();
      for (const [i, row] of payload.patch.entries()) items[payload.offset + i] = row;
      accept({ ...current, items, seq: payload.seq, completed: payload.completed });
    });
    void subscription
      .then(() => {
        if (active) return read();
      })
      .catch(report);
    const online = () => {
      void invoke("sync_online").then(read).catch(report);
    };
    window.addEventListener("online", online);
    return () => {
      active = false;
      window.removeEventListener("online", online);
      void subscription.then((unsubscribe) => unsubscribe()).catch(report);
    };
  }, [accept, read, report]);

  return { view, accept, read };
}
