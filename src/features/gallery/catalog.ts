import { reportFailure } from "@/components/studio/StudioNotice";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { readThumbnail } from "./preview";
import { useSync } from "./sync/state";
import { useCallback, useEffect, useRef, useState } from "react";

export interface CatalogItem {
  id: string;
  name: string;
  kind: string;
  status: string;
  tags: string[];
  technology: string[];
  rating: number | null;
  favorite: boolean;
  notionUrl: string;
  originalUrl: string | null;
  license: string;
  lastEdited: string;
  version: { path: string; commitSha: string } | null;
  versionKey: string | null;
  review?: { note: string; reference: string; at: number; checked: boolean } | null;
  revision?: string;
  cover?: string | null;
  hasCover?: boolean;
  trashed?: boolean;
  shared?: boolean;
  dirty?: boolean;
  conflict?: boolean;
}

export interface LibrarySnapshot {
  items: CatalogItem[];
  repository: string | null;
  syncMode: "off" | "pull" | "both";
  lastSync: string | null;
}
export type SaveItem = (
  item: CatalogItem,
  files?: Record<string, string>,
  localOnly?: boolean,
  image?: { original?: string; allowDuplicate: boolean },
) => Promise<void>;
export type DraftSlot = "draft" | `draft:${string}`;
type ReadableSetting = DraftSlot | "agent" | "examples" | "taste" | "composer" | "galleryView" | "entryArtworkRemoved";
export function setting(key: ReadableSetting, value: string) {
  if (!isTauri()) {
    if (!value && key.startsWith("draft:")) localStorage.removeItem("studio." + key);
    else localStorage.setItem("studio." + key, value);
    return Promise.resolve();
  }
  return invoke<void>("save_setting", { key, value });
}
export function readSetting(key: ReadableSetting | "deck") {
  if (!isTauri() && key === "deck") {
    return Promise.resolve(JSON.stringify(Object.keys(localStorage)
      .filter(key => key.startsWith("studio.draft:")).map(key => key.slice(7))));
  }
  if (!isTauri()) return Promise.resolve(localStorage.getItem("studio." + key));
  return invoke<string | null>("read_setting", { key });
}
function reportSync(error: unknown) { reportFailure("同步未完成",error); }
export function useCatalog() {
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null);
  const [readError, setReadError] = useState<AbortSignal>();
  const generation = useRef(0);
  const readNotice = useRef<AbortController | undefined>(undefined);
  const dismissReadNotice = useCallback(() => {
    readNotice.current?.abort();
    readNotice.current = undefined;
  }, []);
  const reload = useCallback(async () => {
    if (!isTauri()) return null;
    const epoch = ++generation.current;
    let local;
    try {
      local = await invoke<LibrarySnapshot>("read_library");
    } catch (error) {
      if (epoch !== generation.current) return null;
      throw error;
    }
    if (epoch === generation.current && local) {
      dismissReadNotice();
      setLibrary(local);
      setReadError(undefined);
    }
    return local;
  }, [dismissReadNotice]);
  const report = useCallback((error: unknown) => {
    dismissReadNotice();
    const notice = new AbortController();
    readNotice.current = notice;
    setReadError(notice.signal);
    reportFailure("读取失败", error, notice.signal, { persistent: true });
  }, [dismissReadNotice]);
  const sync = useSync(reload, report, reportSync);
  const readSync = sync.read;
  const refresh = useCallback(() => {
    dismissReadNotice();
    setReadError(undefined);
    void reload().catch(report);
  }, [dismissReadNotice, reload, report]);
  useEffect(() => {
    refresh();
    return () => {
      generation.current++;
      dismissReadNotice();
    };
  }, [dismissReadNotice, refresh]);
  const save:  SaveItem = useCallback(
    async (item, files, localOnly = false, image) => {
      const { revision, shared, dirty, conflict, hasCover, ...entry } = item;
      if (files) {
        const parts = Object.entries(files);
        const bytes = parts.reduce((n, [path, data]) => n + new TextEncoder().encode(path).length + data.length + 6, 1);
        if (parts.length > 1024 || bytes > 192 * 1024 * 1024) throw Error("素材包超过 192 MiB 或 1024 个文件");
      }
      const before = ++generation.current;
      const updated = await invoke<CatalogItem>("save_record", {
        entry,
        expected: revision ?? null,
        files: files ?? null,
        localOnly,
        import: image,
      }).catch(async (error: unknown) => {
        if (error !== "duplicate-asset") await reload().catch(report);
        throw error;
      });
      if (generation.current !== before || !library) {
        await reload().catch(report);
      } else {
        setLibrary(current => {
          if (!current) return current;
          const items = current.items.slice();
          const index = items.findIndex(row => row.id === updated.id);
          if (index < 0) items.push(updated);
          else items[index] = updated;
          return { ...current, items };
        });
      }
      void readSync().catch(reportSync);
    },
    [reload, report, readSync, library],
  );
  return {
    library,
    save,
    reload,
    refresh,
    sync,
    hasError: !!readError && !library,
    retryRead: readError && library ? {
      signal: readError,
      run() {
        if (!readError.aborted) refresh();
      },
    } : undefined,
  };
}

export function itemCover(item: CatalogItem, original = false) {
  const { id, revision } = item;
  if (!item.hasCover || !revision) return Promise.resolve(item.cover ?? null);
  if (original) return invoke<string | null>("read_image", { id, revision, original });
  return readThumbnail({ id, revision, original });
}
