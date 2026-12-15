import { reportFailure } from "@/components/studio/StudioNotice";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CatalogItem } from "./catalog";
import type { Files } from "./packages";

export interface PreviewTicket {
  url: string;
  session: string;
}

export interface AssetRef {
  id: string;
  versionKey: string;
}

export interface AssetVariant {
  id: string;
  label: string;
  description: string;
}

export interface PreviewIntent {
  asset: AssetRef;
  variantId: string | null;
  slot: "card" | "workbench" | "hover";
}

type OpenResult = { kind: "ready"; ticket: PreviewTicket } | { kind: "failed"; message: string };

export type PreviewState = ({ kind: "loading" } | OpenResult) & {
  intent: PreviewIntent;
};

const messages = new Map<unknown, string>([
  ["missingConfig", "未配置 GitHub 资产仓库"],
  ["missingCredential", "未配置 GitHub 凭据"],
  ["credentialUnavailable", "无法读取系统凭据"],
  ["accessDenied", "无权读取素材"],
  ["missingVersion", "素材版本缺失"],
  ["invalidAsset", "素材校验失败"],
  ["unknownVariant", "找不到此样式"],
]);

const coverCache = new Map<string, string>();
const coverInFlight = new Map<string, Promise<string | null>>();

export function assetErrorMessage(error: unknown) {
  return messages.get(error) ?? "无法加载素材";
}

async function loadPreview({ asset, slot, variantId }: PreviewIntent): Promise<OpenResult> {
  try {
    const ticket = await invoke<PreviewTicket>("open_preview", {
      ...asset,
      variantId,
      warmedOnly: slot === "hover",
    });
    return { kind: "ready", ticket };
  } catch (error: unknown) {
    return { kind: "failed", message: assetErrorMessage(error) };
  }
}

export function openDraftPreview(files: Files) {
  return invoke<PreviewTicket>("preview_draft", { files });
}

export function releasePreview({ session }: PreviewTicket) {
  return invoke<void>("close_preview", { session }).catch(() => undefined);
}

export function matchesAsset(item: Pick<CatalogItem, "id" | "versionKey">, asset: AssetRef) {
  return item.id === asset.id && item.versionKey === asset.versionKey;
}

const HOVER_PREPARE_MS = 200;
const HOVER_PLAY_MS = 1100;
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type HoverPreview = {
  intent: PreviewIntent;
  prepareTimer: number;
  playTimer: number;
};

export function usePreviewPlayback({ filteredItems, selected, cardsVisible, workbenchVisible }: {
  filteredItems: CatalogItem[];
  selected: CatalogItem | null;
  cardsVisible: boolean;
  workbenchVisible: boolean;
}) {
  const hovered = useRef<HoverPreview | null>(null);
  const cardMediaRef = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const wanted = useRef<PreviewIntent | null>(null);
  const active = useRef<Extract<PreviewState, { kind: "ready" }> | null>(null);
  const running = useRef(false);
  const reserved = useRef<PreviewIntent | null>(null);

  const reconcile = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (;;) {
        const intent = wanted.current;
        const current = active.current;
        if (current && (!intent || !matchesAsset(intent.asset, current.intent.asset))) {
          active.current = null;
          await releasePreview(current.ticket);
          continue;
        }
        if (!intent) return;
        const result =
          current && current.intent.variantId === intent.variantId
            ? { kind: "ready" as const, ticket: current.ticket }
            : await loadPreview(intent);
        if (result.kind === "ready") active.current = { ...result, intent };
        if (wanted.current !== intent) continue;
        if (result.kind === "failed" && current) {
          active.current = null;
          await releasePreview(current.ticket);
          if (wanted.current !== intent) continue;
        }
        if (reserved.current !== intent) {
          if (result.kind === "failed") reportFailure("预览失败", result.message);
          setPreview({ ...result, intent });
        }
        return;
      }
    } finally {
      running.current = false;
    }
  }, []);

  const reserve = useCallback(
    (intent: PreviewIntent) => {
      if (intent.slot !== "hover" || wanted.current || running.current) return;
      reserved.current = intent;
      wanted.current = intent;
      void reconcile();
    },
    [reconcile],
  );

  const play = useCallback(
    (intent: PreviewIntent) => {
      if (intent.slot === "hover" && wanted.current && wanted.current.slot !== "hover") return;
      reserved.current = null;
      wanted.current = intent;
      const current = active.current;
      setPreview(
        !running.current &&
          current &&
          matchesAsset(intent.asset, current.intent.asset) &&
          current.intent.variantId === intent.variantId
          ? { kind: "ready", ticket: current.ticket, intent }
          : { kind: "loading", intent },
      );
      void reconcile();
    },
    [reconcile],
  );

  const stopIfCurrent = useCallback(
    (intent: PreviewIntent | null) => {
      if (intent && wanted.current !== intent) return;
      reserved.current = null;
      wanted.current = null;
      setPreview(null);
      void reconcile();
    },
    [reconcile],
  );
  const stop = useCallback(() => stopIfCurrent(null), [stopIfCurrent]);

  useEffect(
    () => () => {
      wanted.current = null;
      void reconcile();
    },
    [reconcile],
  );

  const cancelHover = useCallback(() => {
    const current = hovered.current;
    if (!current) return;
    hovered.current = null;
    window.clearTimeout(current.prepareTimer);
    window.clearTimeout(current.playTimer);
    stopIfCurrent(current.intent);
  }, [stopIfCurrent]);

  function startHover(asset: AssetRef, variantId: string | null = null) {
    cancelHover();
    const intent: PreviewIntent = { asset, slot: "hover", variantId };
    hovered.current = {
      intent,
      prepareTimer: window.setTimeout(() => reserve(intent), HOVER_PREPARE_MS),
      playTimer: window.setTimeout(() => {
        if (hovered.current?.intent === intent) play(intent);
      }, HOVER_PLAY_MS),
    };
  }

  function leaveCard(item: CatalogItem) {
    if (hovered.current && matchesAsset(item, hovered.current.intent.asset)) cancelHover();
  }

  useLayoutEffect(() => {
    const asset = hovered.current?.intent.asset;
    if (asset && !filteredItems.some((item) => matchesAsset(item, asset))) cancelHover();
  }, [cancelHover, filteredItems]);

  useEffect(() => {
    const preference = window.matchMedia(REDUCED_MOTION_QUERY);
    preference.addEventListener("change", cancelHover);
    window.addEventListener("blur", cancelHover);
    return () => {
      preference.removeEventListener("change", cancelHover);
      window.removeEventListener("blur", cancelHover);
      cancelHover();
    };
  }, [cancelHover]);

  const slot = preview?.intent.slot;
  const visible = slot === "workbench" ? workbenchVisible : cardsVisible;
  const manualPreview = visible && preview && slot !== "hover" && selected && matchesAsset(selected, preview.intent.asset)
    ? preview : null;
  const workbenchPreview = slot === "workbench" ? manualPreview : null;
  const cardPreview = slot === "card" ? manualPreview
    : cardsVisible && slot === "hover" && preview?.kind === "ready" ? preview : null;

  useEffect(() => {
    if (preview && preview.intent.slot !== "hover" && !manualPreview) stopIfCurrent(preview.intent);
  }, [preview, manualPreview, stopIfCurrent]);

  useEffect(() => {
    const playing = cardPreview;
    const card = cardMediaRef.current?.closest("article");
    if (!playing || !card) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry || entry.isIntersecting) return;
        if (playing.intent.slot === "hover" && hovered.current?.intent === playing.intent) {
          cancelHover();
        } else {
          stopIfCurrent(playing.intent);
        }
      },
      { root: card.closest(".gallery-scroll") },
    );
    observer.observe(card);
    return () => observer.disconnect();
  }, [cancelHover, cardPreview, stopIfCurrent]);

  return { cardPreview, workbenchPreview, manualPreview, play, stop, startHover, cancelHover, leaveCard, cardMediaRef };
}

export function preparePreview(asset: AssetRef) {
  return invoke<"ready" | "busy" | "unavailable">("prepare_preview", { ...asset }).catch(
    () => "unavailable" as const,
  );
}

export function readAssetDetails(asset: AssetRef) {
  return invoke<AssetVariant[]>("read_asset_details", { ...asset });
}

export function readVariantSnippet(asset: AssetRef, variantId: string) {
  return invoke<string>("read_variant_snippet", { ...asset, variantId });
}

export function loadCover(id: string, versionKey: string): Promise<string | null> {
  if (!isTauri()) return Promise.resolve(null);
  const cached = coverCache.get(versionKey);
  if (cached) return Promise.resolve(cached);
  const pending = coverInFlight.get(versionKey);
  if (pending) return pending;

  const request = invoke<string>("load_cover", { id, versionKey })
    .then((dataUrl) => {
      if (coverCache.size >= 64) coverCache.delete(coverCache.keys().next().value!);
      coverCache.set(versionKey, dataUrl);
      return dataUrl;
    })
    .catch(() => null)
    .finally(() => {
      coverInFlight.delete(versionKey);
    });

  coverInFlight.set(versionKey, request);
  return request;
}
