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
  previous?: PreviewTicket;
  presented?: boolean;
};

export function isPreviewSwitching(preview: PreviewState | null) {
  return !!preview && preview.kind !== "failed" && !preview.presented;
}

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

async function loadPreview({ asset, slot, variantId }: PreviewIntent, retain?: string): Promise<OpenResult> {
  try {
    const ticket = await invoke<PreviewTicket>("open_preview", {
      ...asset,
      variantId,
      warmedOnly: slot === "hover",
      retain,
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

type PreviewRequest = {
  intent: PreviewIntent;
  reserved: boolean;
  result?: OpenResult;
};

function samePreview(a: PreviewIntent, b: PreviewIntent) {
  return matchesAsset(a.asset, b.asset) && a.variantId === b.variantId;
}

type HoverPreview = {
  card: HTMLElement;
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
  const wanted = useRef<PreviewRequest | null>(null);
  const shown = useRef<{ intent: PreviewIntent; ticket: PreviewTicket } | null>(null);

  const discard = useCallback((keepShown: boolean) => {
    const pending = wanted.current?.result;
    wanted.current = null;
    if (pending?.kind === "ready" && pending.ticket !== shown.current?.ticket) void releasePreview(pending.ticket);
    if (!keepShown && shown.current) {
      void releasePreview(shown.current.ticket);
      shown.current = null;
    }
  }, []);

  const present = useCallback((ticket: PreviewTicket) => {
    const request = wanted.current;
    if (request?.result?.kind !== "ready" || request.result.ticket !== ticket ||
        request.intent.slot !== "workbench" || shown.current?.ticket === ticket) return;
    if (shown.current) void releasePreview(shown.current.ticket);
    shown.current = { intent: request.intent, ticket };
    setPreview({ ...request.result, intent: request.intent, presented: true });
  }, []);

  const requestPreview = useCallback((intent: PreviewIntent, reserved: boolean) => {
    const last = wanted.current;
    if (intent.slot === "hover" && last && (reserved || last.intent !== intent)) return;
    if (last && last.intent.slot === intent.slot && !last.reserved && last.result?.kind !== "failed" && samePreview(last.intent, intent)) return;
    const keep = intent.slot === "workbench";
    const previous = keep ? shown.current : null;
    if (!reserved && last && samePreview(last.intent, intent) &&
        last.result?.kind !== "failed" && (last.intent === intent ||
        (last.intent.slot === "hover" && intent.slot === "card" && last.result))) {
      last.reserved = false;
      last.intent = intent;
      setPreview({ ...(last.result ?? { kind: "loading" as const }), intent });
      return;
    }
    discard(keep);
    const request: PreviewRequest = { intent, reserved };
    wanted.current = request;
    if (previous && samePreview(previous.intent, intent)) {
      request.result = { kind: "ready", ticket: previous.ticket };
      setPreview({ ...request.result, intent, presented: true });
      return;
    }
    if (!reserved) setPreview({ kind: "loading", intent, previous: previous?.ticket });
    void loadPreview(intent, previous?.ticket.session).then(result => {
      const leftCard = request.intent.slot === "hover" && !hovered.current?.card.matches(":hover");
      if (wanted.current !== request || leftCard) {
        if (result.kind === "ready") void releasePreview(result.ticket);
        return;
      }
      request.result = result;
      if (request.reserved) return;
      if (result.kind === "failed" && request.intent.slot !== "hover") reportFailure("预览失败", result.message);
      setPreview({ ...result, intent: request.intent, previous: previous?.ticket });
    });
  }, [discard]);

  const play = useCallback((intent: PreviewIntent) => requestPreview(intent, false), [requestPreview]);

  const stopIfCurrent = useCallback((intent: PreviewIntent | null) => {
    if (intent && wanted.current?.intent !== intent) return;
    discard(false);
    setPreview(null);
  }, [discard]);
  const stop = useCallback(() => stopIfCurrent(null), [stopIfCurrent]);

  useEffect(() => () => discard(false), [discard]);

  const cancelHover = useCallback(() => {
    const current = hovered.current;
    if (!current) return;
    hovered.current = null;
    window.clearTimeout(current.prepareTimer);
    window.clearTimeout(current.playTimer);
    stopIfCurrent(current.intent);
  }, [stopIfCurrent]);

  function startHover(card: HTMLElement, asset: AssetRef, variantId: string | null = null) {
    cancelHover();
    const intent: PreviewIntent = { asset, slot: "hover", variantId };
    const stillOver = () => hovered.current?.intent === intent && card.isConnected && card.matches(":hover");
    hovered.current = {
      card, intent,
      prepareTimer: window.setTimeout(() => { if (stillOver()) requestPreview(intent, true); }, HOVER_PREPARE_MS),
      playTimer: window.setTimeout(() => {
        if (stillOver()) play(intent);
        else stopIfCurrent(intent);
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

  return { cardPreview, workbenchPreview, manualPreview, play, present, stop, startHover, cancelHover, leaveCard, cardMediaRef };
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
  return readThumbnail({ id, versionKey });
}

export function readThumbnail(args: { id: string; revision: string; original: false } | { id: string; versionKey: string }) {
  const key = JSON.stringify(args);
  const cached = coverCache.get(key);
  if (cached) {
    coverCache.delete(key);
    coverCache.set(key, cached);
    return Promise.resolve(cached);
  }
  const pending = coverInFlight.get(key);
  if (pending) return pending;

  const read = "revision" in args
    ? invoke<string | null>("read_image", args)
    : invoke<string>("load_cover", args).catch(() => null);
  const request = read.then(dataUrl => {
    if (!dataUrl) return null;
    if (coverCache.size >= 64) coverCache.delete(coverCache.keys().next().value!);
    coverCache.set(key, dataUrl);
    return dataUrl;
  }).finally(() => coverInFlight.delete(key));

  coverInFlight.set(key, request);
  return request;
}
