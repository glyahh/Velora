import { isTauri } from "@tauri-apps/api/core";
import { StudioNotice, reportFailure, reportSuccess } from "@/components/studio/StudioNotice";
import {
  Filter, ArrowDownWideNarrow,
  Tags,
  Link2,
  CheckSquare,
  Blend,
  Bookmark,
  CodeXml,
  Copy,
  Ellipsis,
  Plus,
  Trash2,
  WandSparkles,
  Image,
  RotateCcw,
  Archive,
  Box,
  Check,
  ChevronLeft,
  CloudOff,
  Columns2,
  FileText,
  Folder,
  LayoutGrid,
  Layers,
  List,
  Play,
  Search,
  Square,
  Star,
  X,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { AssetCover } from "@/components/studio/AssetCover";
import {
  buildAgentInstruction,
  copyText,
  PreviewFrame,
  PreviewWorkbench,
} from "@/components/studio/PreviewWorkbench";
import { StudioContextMenu, type ContextMenuState } from "@/components/studio/StudioContextMenu";
import { StudioHome, ArtworkDetails, DefaultArtwork, sampleArtwork, type Passage, type HomeEntry, type PortalStartup } from "@/components/studio/StudioHome";
import { StudioSelect } from "@/components/studio/StudioSelect";
import { WindowTitlebar } from "@/components/studio/WindowTitlebar";
import { cn } from "@/lib/utils";
import { useCatalog, readSetting, setting, type CatalogItem } from "./catalog";
import { useNavigation, useStudioRoute } from "./navigation";
import { componentCode } from "./packages";
import { Organize, CoverEditor } from "./Organize";
import { Collect, Sheet } from "./LibraryTools";
import { matchesSearch } from "./search";
import { useCardWindow } from "./useCardWindow";
import { warmHorizon } from "./AgentHorizon";
import { AgentPage, type AgentInput } from "./AgentPage";
import { StudioSettings, type OpenStudioSettings, type SettingsRequest } from "./StudioSettings";

import { invoke } from "@tauri-apps/api/core";
import "./studio-library.css";
import { captureFrame } from "./reference";
import {
  assetErrorMessage,
  isPreviewSwitching,
  matchesAsset,
  preparePreview,
  readAssetDetails,
  usePreviewPlayback,
  type AssetRef,
  type AssetVariant,
  REDUCED_MOTION_QUERY,
  type PreviewState,
} from "./preview";

const SyncPanel = lazy(() => import("./sync/SyncPanel").then(({ SyncPanel }) => ({ default: SyncPanel })));

const categories = [
  { id: "all", label: "全部素材", Icon: LayoutGrid },
  { id: "motion", label: "动效", Icon: Play },
  { id: "component", label: "组件", Icon: Layers },
  { id: "page", label: "页面", Icon: FileText },
  { id: "system", label: "设计系统", Icon: Box },
  { id: "effects", label: "视觉特效", Icon: Blend },
  { id: "favorites", label: "收藏", Icon: Star },
  { id: "external", label: "外部资源库", Icon: Folder },
] as const;

const tierOptions = [
  { value: "all", label: "全部状态" },
  { value: "official", label: "正式" },
  { value: "candidate", label: "候选" },
] as const;
const sortOptions = [
  { value: "recent", label: "最近更新" },
  { value: "name", label: "名称" },
  { value: "rating", label: "评分" },
] as const;
const viewModes = [
  { id: "grid", label: "网格", Icon: LayoutGrid },
  { id: "split", label: "宽卡", Icon: Columns2 },
  { id: "list", label: "列表", Icon: List },
] as const;

type Category = (typeof categories)[number];
type ViewMode = (typeof viewModes)[number]["id"];
type SortMode = (typeof sortOptions)[number]["value"];
type TierFilter = (typeof tierOptions)[number]["value"];

const STARTUP_PREVIEW_COUNT = 2;

const SPRING_BOUNCY = {
  type: "spring" as const,
  stiffness: 500,
  damping: 26,
  mass: 0.7,
};

// Only library records can reach preview sessions, storage and sync.
type GalleryItem = CatalogItem | typeof sampleArtwork;

function isLibraryRecord(item: GalleryItem): item is CatalogItem {
  return "id" in item;
}

function belongsToCategory(item: GalleryItem, category: Category) {
  if (!isLibraryRecord(item)) return category.id === "all";
  switch (category.id) {
    case "external":
      return item.kind === category.label || item.status === "仅参考";
    case "all":
      return true;
    case "favorites":
      return item.favorite;
    default:
      return item.kind === category.label;
  }
}

function isOfficial(item: CatalogItem) {
  return item.status === "已验证" && item.versionKey !== null && item.kind !== "外部资源库";
}

function canPreviewItem(item: CatalogItem) {
  return item.versionKey !== null && item.status !== "仅参考" && item.kind !== "外部资源库";
}

function compareRecentlyEdited(a: GalleryItem, b: GalleryItem) {
  return (b.lastEdited ?? "").localeCompare(a.lastEdited ?? "");
}

type AssetDetails = {
  asset: AssetRef;
  result: { variants: AssetVariant[] } | { error: string };
};

function CardPreview({ preview, title }: { preview: PreviewState; title: string }) {
  if (preview.kind === "ready") {
    return (
      <PreviewFrame
        key={preview.ticket.session}
        className="asset-card-preview-frame"
        title={`${title} 卡片预览`}
        url={preview.ticket.url}
        interactive={preview.intent.slot !== "hover"}
      />
    );
  }
  return null;
}

function CategorySwitcher({
  rows,
  onSelect,
}: {
  rows: { entry: Category; count: number; active: boolean }[];
  onSelect: (entry: Category) => void;
}) {
  const [mode, setMode] = useState<"closed" | "hover" | "locked">("closed");
  const expanded = mode !== "closed";
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>(undefined);
  const cancelTimer = () => window.clearTimeout(timer.current);
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setMode("closed");
  }, []);
  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (!expanded || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    close();
    trigger.current?.focus({ preventScroll: true });
  });

  useEffect(() => {
    function pointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close();
    }
    window.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("keydown", keyDown);
    window.addEventListener("blur", close);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("keydown", keyDown);
      window.removeEventListener("blur", close);
    };
  }, [close]);

  return (
    <div
      className="library-categories"
      ref={root}
      onPointerEnter={(event) => {
        cancelTimer();
        if (!expanded && event.pointerType === "mouse" && !event.buttons)
          timer.current = window.setTimeout(() => {
            setMode((current) => (current === "closed" ? "hover" : current));
          }, 180);
      }}
      onPointerLeave={() => {
        cancelTimer();
        timer.current = window.setTimeout(() => {
          setMode((current) => (current === "hover" ? "closed" : current));
        }, 210);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close();
      }}
    >
      <button
        type="button"
        className="library-category-trigger"
        ref={trigger}
        aria-label="分类"
        aria-expanded={expanded}
        aria-controls="library-categories"
        onClick={() => {
          cancelTimer();
          setMode((current) => (current === "locked" ? "closed" : "locked"));
        }}
      >
        <ChevronLeft size={21} aria-hidden="true" />
      </button>
      <nav
        id="library-categories"
        className="library-tabs"
        aria-label="浏览分类"
        aria-hidden={!expanded}
        inert={!expanded}
      >
        {rows.map(({ entry, count, active }, index) => (
          <button
            key={entry.id}
            type="button"
            aria-label={entry.label}
            aria-pressed={active}
            style={{ transitionDelay: `${expanded ? (rows.length - index - 1) * 20 : index * 15}ms` }}
            onClick={() => {
              close();
              trigger.current?.focus({ preventScroll: true });
              onSelect(entry);
            }}
          >
            {entry.label}
            <span className="studio-nav-count" aria-hidden="true">
              {count}
            </span>
          </button>
        ))}
      </nav>
    </div>
  );
}

function attachDockHover(node: HTMLElement | null) {
  if (!node) return;
  const dock = node;
  let current: HTMLButtonElement | null = null;
  let timer: number | undefined;
  let x = 0, y = 0;
  function clear() {
    window.clearTimeout(timer);
    current?.removeAttribute("data-resting");
    current = null;
  }
  function move(event: PointerEvent) {
    if (event.pointerType === "touch") return;
    const button = event.target instanceof Element ? event.target.closest("button") : null;
    if (!button) return clear();
    if (current === button) {
      if (button.hasAttribute("data-resting") || Math.hypot(event.clientX - x, event.clientY - y) <= 2) return;
    } else {
      dock.style.setProperty("--glow-x", (button.offsetLeft + button.offsetWidth / 2) + "px");
    }
    clear();
    current = button;
    x = event.clientX;
    y = event.clientY;
    timer = window.setTimeout(() => button.setAttribute("data-resting", ""), 280);
  }
  dock.addEventListener("pointermove", move);
  dock.addEventListener("pointerleave", clear);
  dock.addEventListener("pointercancel", clear);
  return () => {
    clear();
    dock.removeEventListener("pointermove", move);
    dock.removeEventListener("pointerleave", clear);
    dock.removeEventListener("pointercancel", clear);
  };
}

export function Gallery() {
  const [category, setCategory] = useState<Category>(categories[0]);
  const store = useCatalog();
  const { library, refresh, save } = store;
  const [panel, setPanel] = useState<"sync" | "collect" | "filters" | "search" | null>(null);
  const [trash, setTrash] = useState(false);
  const { view, navigate, beforeLeave } = useStudioRoute();
  const homeMode = view === "home";
  const [settings, setSettings] = useState<SettingsRequest>();
  const openSettings: OpenStudioSettings = (selectNative = false, current, applied) => {
    setSettings({ selectNative, current, applied });
  };
  const directStartupPending = useRef(isTauri() && !homeMode);
  const [homeVisited, setHomeVisited] = useState(homeMode);
  const [entry, setEntry] = useState<HomeEntry>(() =>
    isTauri() ? "preparing" : "launch",
  );

  const presentPortal = useCallback((phase: PortalStartup) => {
    void invoke("portal_startup", { phase }).then(() => {
      if (phase === "gpuUnavailable") reportFailure("欢迎页动效不可用", new Error("WebGL2 未能绘制欢迎页"));
      if (phase !== "loading" && phase !== "failed")
        setEntry(current => current === "preparing" ? "launch" : current);
    }, error => reportFailure("启动失败", error));
  }, []);

  useEffect(() => {
    if (homeMode) setHomeVisited(true);
    else {
      setEntry("home");
      if (directStartupPending.current) {
        directStartupPending.current = false;
        void invoke("portal_startup", { phase: "routeReady" })
          .catch(error => reportFailure("启动失败", error));
      }
    }
  }, [homeMode]);

  const [passage, setPassage]=useState<Passage>(null);
  const finishPassage=useCallback(()=>setPassage(null),[]);
  const [defaultArt, setDefaultArt] = useState(false);
  useEffect(() => {
    let live = true;
    void readSetting("entryArtworkRemoved").then(
      value => { if (live) setDefaultArt(sampleArtwork.available && value !== "1"); },
      error => { if (live) reportFailure("读取失败", error); },
    );
    return () => { live = false; };
  }, []);
  const [confirmRemoval,setConfirmRemoval]=useState(false);
  useEffect(()=>{
   if(store.hasError || view==="agent" || (view==="home" && passage==="in") || (view==="library" && passage==="out")) finishPassage();
  },[view,passage,finishPassage,store.hasError]);
  const agent = view === "agent";
  const preparingWindow = entry === "preparing";
  useEffect(() => {
    if (!preparingWindow && (!isTauri() || (!homeMode && passage !== "out"))) return warmHorizon();
  }, [preparingWindow, homeMode, passage]);
  const [agentInput, setAgentInput] = useState<AgentInput>();
  const [detailKind, setDetailKind] = useState<"record" | "sample" | null>(null);
  const lightbox = detailKind !== null;
  const dialog = useRef<HTMLDialogElement>(null);
  const selectedTitle = useRef<HTMLHeadingElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const coverTarget = useRef<CatalogItem | null>(null);
  const [sourceView, setSourceView] = useState<string>();
  const [removeTarget, setRemoveTarget] = useState<CatalogItem[]>();
  const [deleting, setDeleting] = useState(false);
  const [organize, setOrganize] = useState<CatalogItem[]>();
  const [editingCover, setEditingCover] = useState<{file: File; item: CatalogItem}>();
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const togglePicked = (id: string) => setPicked(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [assetDetails, setAssetDetails] = useState<AssetDetails | null>(null);
  const [variantChoice, setVariantChoice] = useState<{ asset: AssetRef; id: string } | null>(null);
  const [detailsAttempt, setDetailsAttempt] = useState(0);

  const assetsRepository = library?.repository ?? null;
  const [renamingCard, setRenamingCard] = useState<CatalogItem | null>(null);
  const renamingCardId = renamingCard?.id;
  const [cardDraftName, setCardDraftName] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [techFilter, setTechFilter] = useState("all");
  const [tierFilter, setTierFilter] = useState<TierFilter>("all");
  const [sortMode, setSortMode] = useState<SortMode>("recent");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const chosenView = useRef(false);

  useEffect(() => {
    let live = true;
    void readSetting("galleryView").then(value => {
      const mode = viewModes.find(m => m.id === value);
      if (live && mode && !chosenView.current) setViewMode(mode.id);
    }).catch(error => reportFailure("读取失败",error));
    return () => { live = false; };
  }, []);
  const nav = useNavigation(
    homeMode || agent || lightbox || Boolean(passage || panel || contextMenu || sourceView),
  );
  const sidebarCollapsed = !nav.open;
  const reduced = useReducedMotion();

  const scrollArea = useRef<HTMLDivElement>(null);
  const previousBrowse = useRef<{ category: Category; query: string; tech: string;
    tier: TierFilter; sort: SortMode; scroll: number } | null>(null);
  const pendingScroll = useRef(0);
  // New results start at the first row. Opening details or updating a record
  // leaves the query and scroll position untouched.
  useLayoutEffect(() => {
    setContextMenu(null);
    if (view === "library" && scrollArea.current) scrollArea.current?.scrollTo(0, pendingScroll.current);
    pendingScroll.current = 0;
  }, [view, category.id, trash, searchQuery, techFilter, tierFilter, sortMode]);

  const searchInputRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!passage && panel === "search") searchInputRef.current?.focus({ preventScroll: true });
  }, [panel, passage]);

  const cardRenameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!renamingCardId) return;
    const input = cardRenameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [renamingCardId]);

  const handleSelectCategory = useCallback((next: Category, query = "") => {
    const temporary = next.id === "favorites";
    if (temporary && !previousBrowse.current) previousBrowse.current = {
      category, query: searchQuery, tech: techFilter, tier: tierFilter, sort: sortMode,
      scroll: scrollArea.current?.scrollTop ?? 0,
    };
    if (!temporary) previousBrowse.current = null;
    setPicked(new Set());
    setTrash(false);
    setSearchQuery(query);
    setPanel(query ? "search" : null);
    setCategory(next);
    setTechFilter("all");
    setTierFilter("all");
    if (homeMode && !reduced && !store.hasError) setPassage("in");
    void navigate("library");
  }, [navigate, homeMode, reduced, store.hasError, category, searchQuery, techFilter, tierFilter, sortMode]);

  function returnToBrowse() {
    const prior = previousBrowse.current;
    if (!prior) return handleSelectCategory(categories[0]);
    previousBrowse.current = null;
    pendingScroll.current = prior.scroll;
    setTrash(false);
    setCategory(prior.category);
    setSearchQuery(prior.query);
    setTechFilter(prior.tech);
    setTierFilter(prior.tier);
    setSortMode(prior.sort);
    setPanel(null);
  }

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (passage) {
        if (event.key === "Tab" || event.key === "Enter" ||
          ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k")) event.preventDefault();
        return;
      }
      if (event.key === "Enter" && event.target === document.body && homeMode && !event.isComposing && !event.repeat && !document.querySelector("dialog[open]")) {
        handleSelectCategory(categories[0]);
        return;
      }
      if (event.key === "Escape" && !event.isComposing && !event.defaultPrevented && !document.querySelector("dialog[open]")) {
        if (event.repeat) return;
        if (contextMenu) {
          setContextMenu(null);
          contextMenu.trigger.focus({ preventScroll: true });
          return;
        }
        if (panel === "filters" || panel === "search") {
          event.preventDefault();
          setPanel(null);
          (panel === "filters" ? filterButton : searchButton).current?.focus({ preventScroll: true });
          return;
        }
        if (!agent) setPicked(current => current.size ? new Set() : current);
        if (agent &&
          (event.target === document.body || event.target instanceof HTMLTextAreaElement) &&
          document.querySelector('.studio-agent[data-horizon="idle"]') &&
          !document.querySelector('.engine-board, .draft-actions, [role="menu"]')) {
          void navigate("library", true);
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (agent || document.querySelector("dialog[open]")) return;
        setContextMenu(null);
        if (homeMode) {
          const workspace = document.querySelector(".studio-workspace");
          handleSelectCategory(categories[0]);
          setPassage(null);
          if (!reduced) workspace?.animate([{opacity:0},{opacity:1}],{duration:240,easing:"ease-out"});
        }
        setPanel("search");
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [homeMode, agent, handleSelectCategory, navigate, passage, reduced, contextMenu, panel]);

  const handleRenameAsset = (original: CatalogItem, nextName: string) => {
    if (!library?.items.some(row => row.id === original.id && row.revision === original.revision)) {
      reportFailure("素材已更新", "请核对后再重命名");
      return;
    }
    const name = nextName.trim();
    if (name && name !== original.name) {
      void updateItem(original, { name });
    }
  };

  const beginCardRename = (item: CatalogItem) => {
    setCardDraftName(item.name);
    setRenamingCard(item);
  };

  const commitCardRename = () => {
    const item = renamingCard;
    if (!item) return;
    handleRenameAsset(item, cardDraftName);
    setRenamingCard(null);
  };

  const activeItems = useMemo(
    () => (library?.items ?? []).filter(item => item.status !== "淘汰" && !!item.trashed === trash),
    [library?.items, trash],
  );
  const handleError = (e: unknown) => reportFailure("操作失败", e);
  async function updateItem(item: CatalogItem, changes: Partial<CatalogItem>, localOnly = false) {
    try {
      await save({ ...item, ...changes }, undefined, localOnly);
      if (changes.trashed) reportSuccess(localOnly ? "已从本机移除" : "已移到废纸篓");
      else if (changes.trashed === false) reportSuccess("已恢复素材");
      else if (changes.cover) reportSuccess("已更新封面");
    } catch (error) {
      reportFailure("保存失败", error);
    }
  }

  useEffect(() => {
    if (trash || agent || window.matchMedia(REDUCED_MOTION_QUERY).matches)
      return;
    const firstCards = activeItems
      .filter(canPreviewItem)
      .sort(compareRecentlyEdited)
      .slice(0, STARTUP_PREVIEW_COUNT);
    for (const { id, versionKey } of firstCards) {
      if (versionKey) void preparePreview({ id, versionKey });
    }
  }, [activeItems, agent, trash]);

  const galleryItems = useMemo<GalleryItem[]>(() =>
    defaultArt && !trash && !store.hasError ? [...activeItems, sampleArtwork] : activeItems,
    [activeItems, defaultArt, trash, store.hasError],
  );
  const categoryCounts = useMemo(() => categories.map(entry => ({
    entry,
    count: galleryItems.filter(item => belongsToCategory(item, entry)).length,
  })), [galleryItems]);
  const categoryRows = categoryCounts.map(({ entry, count }) => ({
    entry,
    count,
    active: !trash && entry.id === category.id,
  }));

  const categoryItems = useMemo(
    () => galleryItems.filter((item) => belongsToCategory(item, category)),
    [galleryItems, category],
  );

  const availableTech = useMemo(() => {
    const set = new Set<string>();
    for (const item of categoryItems) {
      for (const tech of item.technology) set.add(tech);
    }
    return [...set].sort((a, b) => a.localeCompare(b, "en"));
  }, [categoryItems]);

  const visibleItems = useMemo(() => {
    const keyword = searchQuery.trim().toLowerCase();
    return categoryItems
      .filter((item) => {
        if (techFilter !== "all" && !item.technology.includes(techFilter)) {
          return false;
        }
        if (tierFilter !== "all") {
          if (!isLibraryRecord(item)) return false;
          if (tierFilter === "official" && !isOfficial(item)) return false;
          if (tierFilter === "candidate" && (isOfficial(item) || item.kind === "外部资源库")) return false;
        }
        return matchesSearch(item, keyword);
      })
      .sort((a, b) => {
        if (sortMode === "name") {
          return a.name.localeCompare(b.name, "zh-CN");
        }
        if (sortMode === "rating") {
          const scoreDiff = (b.rating ?? -1) - (a.rating ?? -1);
          if (scoreDiff !== 0) return scoreDiff;
        }
        return compareRecentlyEdited(a, b);
      });
  }, [categoryItems, searchQuery, techFilter, tierFilter, sortMode]);

  const retainedId = renamingCardId ?? selectedId;
  const retainedIndex = useMemo(() => visibleItems.findIndex(item => isLibraryRecord(item) && item.id === retainedId),
    [visibleItems, retainedId]);
  const windowed = useCardWindow(scrollArea, visibleItems.length, view, viewMode, category.id,
    visibleItems.indexOf(sampleArtwork), retainedIndex);
  const filteredItems = useMemo(
    () => visibleItems.filter(isLibraryRecord),
    [visibleItems],
  );
  const batch = filteredItems.filter(item => picked.has(item.id));
  useEffect(() => {
    setPicked(current => current.size ? new Set() : current);
  }, [view, category.id, trash, searchQuery, techFilter, tierFilter]);
  async function removeItems(targets: CatalogItem[], local: boolean) {
    if (deleting) return;
    setDeleting(true);
    const failed: string[] = [];
    const errors: string[] = [];
    for (const item of targets) {
      try { await save({ ...item, trashed:true }, undefined,local); }
      catch(error) { failed.push(item.id); errors.push(item.name + " · " + String(error)); }
    }
    setDeleting(false);
    setPicked(new Set(failed));
    setRemoveTarget(undefined);
    if (failed.length) reportFailure("保存失败",errors.join("\\n"));
    else reportSuccess(local ? "已从本机移除" : "已移到废纸篓");
  }
  const selectedIndex = useMemo(
    () => filteredItems.findIndex((item) => item.id === selectedId),
    [filteredItems, selectedId],
  );
  const selectedItem = selectedIndex >= 0 ? filteredItems[selectedIndex] : null;
  useEffect(() => {
    if (!selectedId || selectedIndex < 0) setSelectedId(filteredItems[0]?.id ?? null);
  }, [filteredItems, selectedId, selectedIndex]);

  const selectedVersionKey = !agent && !trash ? selectedItem?.versionKey : null;
  const selectedAssetId = selectedItem?.id;
  useEffect(() => {
    if (homeMode || !selectedAssetId || !selectedVersionKey || !detailKind) return;
    const asset = { id: selectedAssetId, versionKey: selectedVersionKey };
    let active = true;
    void readAssetDetails(asset).then(
      (variants) => {
        if (active) setAssetDetails({ asset, result: { variants } });
      },
      (error: unknown) => {
        if (active) {
          const message = assetErrorMessage(error);
          reportFailure("读取失败", message);
          setAssetDetails({ asset, result: { error: message } });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [homeMode, selectedAssetId, selectedVersionKey, detailsAttempt, detailKind]);

  const details =
    selectedItem &&
    assetDetails &&
    matchesAsset(selectedItem, assetDetails.asset)
      ? assetDetails.result
      : null;
  const variants = details && "variants" in details ? details.variants : [];
  const selectedVariant =
    selectedItem && variantChoice && matchesAsset(selectedItem, variantChoice.asset)
      ? variants.find((variant) => variant.id === variantChoice.id)
      : undefined;

  const libraryVisible = view === "library" && !trash;
  const cardsVisible = libraryVisible && !lightbox;
  const {
    cardPreview, workbenchPreview, manualPreview, play, present, stop: closePreview,
    startHover, cancelHover, leaveCard, cardMediaRef,
  } = usePreviewPlayback({
    filteredItems, selected: selectedItem, cardsVisible, workbenchVisible: libraryVisible && detailKind === "record",
  });

  useLayoutEffect(() => {
    cancelHover();
  }, [
    cancelHover,
    category,
    contextMenu,
    searchQuery,
    techFilter,
    tierFilter,
    sortMode,
    homeMode,
    renamingCardId,
    viewMode,
    agent,
    panel,
    nav.open,
    lightbox,
    trash,
  ]);

  const chosenStyle = (item: CatalogItem) =>
    variantChoice && matchesAsset(item, variantChoice.asset) ? variantChoice.id : null;

  const startCardHover = (event: ReactPointerEvent<HTMLLIElement>, item: CatalogItem) => {
    if (
      !cardsVisible || picked.size > 0 || viewMode === "list" ||
      (panel && panel !== "search") ||
      event.pointerType !== "mouse" ||
      event.buttons !== 0 ||
      contextMenu ||
      renamingCardId ||
      manualPreview ||
      !item.versionKey ||
      !canPreviewItem(item) ||
      window.matchMedia(REDUCED_MOTION_QUERY).matches
    )
      return;

    startHover(event.currentTarget, { id: item.id, versionKey: item.versionKey }, chosenStyle(item));
  };

  const showPreview = (
    item: CatalogItem,
    slot: "card" | "workbench" = "workbench",
    variantId = chosenStyle(item),
  ) => {
    if (trash || !item.versionKey) return;
    setSelectedId(item.id);
    if (slot === "workbench") setDetailKind("record");
    play({ asset: { id: item.id, versionKey: item.versionKey }, slot, variantId });
    cancelHover();
  };

  const selectVariant = (variant: AssetVariant) => {
    if (!selectedItem?.versionKey) return;
    setVariantChoice({
      asset: { id: selectedItem.id, versionKey: selectedItem.versionKey },
      id: variant.id,
    });
    showPreview(selectedItem, manualPreview?.intent.slot === "card" ? "card" : "workbench", variant.id);
  };

  const handleEnterFromHome = (query: string) => {
    handleSelectCategory(categories[0], query);
  };

  const handleSelectCard = (item: CatalogItem) => {
    cancelHover();
    closePreview();
    setSelectedId(item.id);
    setDetailKind("record");
  };

  const handleCardContextMenu = (event: ReactMouseEvent<HTMLElement>, item: CatalogItem) => {
    event.preventDefault();
    event.stopPropagation();
    if (trash) return;
    cancelHover();
    const rect = event.currentTarget.getBoundingClientRect();
    const keyboard = !event.clientX && !event.clientY;
    setContextMenu({
      x: keyboard ? rect.left : event.clientX,
      y: keyboard ? rect.bottom : event.clientY,
      itemId: item.id,
      trigger: event.currentTarget.querySelector("h3") ?? event.currentTarget,
      canPreview: canPreviewItem(item),
      isPreviewing: Boolean(manualPreview && matchesAsset(item, manualPreview.intent.asset)),
    });
  };

  function clearFilters() {
    setSearchQuery("");
    setTechFilter("all");
    setTierFilter("all");
  }
  const hasFilters =
    searchQuery.trim().length > 0 || techFilter !== "all" || tierFilter !== "all";

  function renderEmptyState() {
    if (!library && store.hasError) {
      return <button type="button" className="studio-btn-outline" onClick={refresh}>重试读取</button>;
    }
    if (!library && isTauri()) return <span role="status">加载中…</span>;
    if (hasFilters) {
      return <div className="empty-search">
        <div className="search-papers" aria-hidden="true"><i/><i/><span><Search /></span></div>
        <strong>{searchQuery.trim() ? "没有找到「" + searchQuery.trim() + "」" : "没有匹配的素材"}</strong>
        <button type="button" onClick={() => {clearFilters(); setPanel(null);}}>清除筛选</button>
      </div>;
    }
    if (trash) return <span role="img" aria-label="废纸篓为空"><StackedCards /></span>;
    if (category.id === "favorites") {
      return (
        <button type="button" className="studio-btn-outline" onClick={() => handleSelectCategory(categories[0])}>
          返回全部素材
        </button>
      );
    }
    return (
      <button type="button" aria-label="打开素材收集面板" className="collect-art" onClick={() => setPanel("collect")}>
        <StackedCards />
      </button>
    );
  }

  const techOptions = [
    { value: "all", label: "全部技术栈" },
    ...availableTech.map((tech) => ({ value: tech, label: tech })),
  ];

  const menuItem = contextMenu && filteredItems.find(item => item.id === contextMenu.itemId);
  const exitPreview = useCallback(() => {
    closePreview();
    setDetailKind(null);
  }, [closePreview]);
  useLayoutEffect(() => {
    if (view !== "library") {
      exitPreview();
      setPanel(null);
    }
    cancelHover();
    setContextMenu(null);
    if (view !== "agent") setAgentInput(undefined);
    if (view === "home") setTrash(false);
  }, [view, exitPreview, cancelHover]);
  const showDetails = useCallback((node: HTMLDialogElement | null) => {
    if (!node) return;
    dialog.current = node;
    node.showModal();
    return () => {
      dialog.current = null;
      node.close();
      if (detailKind === "record") selectedTitle.current?.focus({ preventScroll: true });
    };
  }, [detailKind]);
  const detailItem = detailKind === "sample"
    ? visibleItems.find(item => item === sampleArtwork)
    : selectedItem;
  useEffect(() => {
    if (lightbox && !detailItem) exitPreview();
  }, [detailItem, lightbox, exitPreview]);
  function showSavedCollection(id: string) {
    handleSelectCategory(categories[0]);
    setSortMode("recent");
    setSelectedId(id);
  }
  function edit(item?: CatalogItem) {
    const variant = item?.id === selectedId ? selectedVariant : undefined;
    setAgentInput(item ? { item, variant } : undefined);
    void navigate("agent", true);
  }
  async function readCode(item: CatalogItem, open = false) {
    if (!item.versionKey) {
      const url = item.originalUrl || item.notionUrl;
      if (!url) throw new Error("此参考没有链接");
      await copyText(url);
    } else {
      const chosen = item.id === selectedId ? selectedVariant : undefined;
      if (!chosen && (await readAssetDetails({ id: item.id, versionKey: item.versionKey })).length) {
        handleSelectCard(item);
        return;
      }
      const code = await componentCode(item, chosen?.id);
      if (open) {
        setSourceView(code);
        return;
      }
      await copyText(code);
    }
    reportSuccess("已复制");
  }
  async function exportPack(item: CatalogItem) {
    const path = await invoke<string>("export_package", { id:item.id, versionKey:item.versionKey });
    reportSuccess("已导出到下载目录", path);
  }
  const switchingPreview = isPreviewSwitching(workbenchPreview);
  const workbench = (
    <PreviewWorkbench
      item={selectedItem}
      displayName={selectedItem ? selectedItem.name : ""}
      assetsRepository={assetsRepository}
      itemIndex={Math.max(0, selectedIndex)}
      canPreview={!trash && !!selectedItem && canPreviewItem(selectedItem)}
      preview={workbenchPreview}
      onPresented={present}
      variants={variants}
      selectedVariant={selectedVariant}
      detailsError={details && "error" in details ? details.error : undefined}
      onSelectVariant={selectVariant}
      onRetryDetails={() => {
        setAssetDetails(null);
        setDetailsAttempt((v) => v + 1);
      }}
      onOpenPreview={showPreview}
      onClosePreview={closePreview}
      onRename={handleRenameAsset}
      onDismiss={exitPreview}
      onFavorite={item => void updateItem(item, { favorite: !item.favorite })}
      tools={
        <>
          {selectedItem?.revision && <button title="整理素材" aria-label="整理素材"
            onClick={() => setOrganize([selectedItem])}><Tags /></button>}
          {selectedItem?.revision && (
            <button
              title="微调组件"
              aria-label="微调组件"
              disabled={switchingPreview}
              onClick={() => edit(selectedItem)}
            >
              <WandSparkles />
            </button>
          )}
          {selectedItem?.versionKey && (
            <button
              title={variants.length && !selectedVariant ? "先选择款式" : "复制代码"}
              disabled={switchingPreview || (!!variants.length && !selectedVariant)}
              aria-label="复制代码"
              onClick={() => void readCode(selectedItem).catch(handleError)}
            >
              <Copy />
            </button>
          )}
          {selectedItem?.revision && workbenchPreview?.presented && (
            <button
              aria-label="用当前帧做封面"
              title="用当前帧做封面"
              onClick={() => {
                const frame = dialog.current?.querySelector("iframe");
                if (frame)
                  void captureFrame(frame)
                    .then((cover) => updateItem(selectedItem, { cover }))
                    .catch(handleError);
              }}
            >
              <Image />
            </button>
          )}
        </>
      }
    />
  );
  const titlebar = (agentTools?: ReactNode, workName?: string, onHome?: () => void, previewControl?: ReactNode, onSettings?: () => void) => (
      <WindowTitlebar
        agentTools={agentTools}
        onAgentHome={onHome}
        previewControl={previewControl}
        workName={workName}
        sidebarCollapsed={sidebarCollapsed}
        homeMode={homeMode}
        pinned={nav.pin}
        agent={agent}
        syncOpen={panel === "sync"}
        syncPhase={store.sync.view.phase}
        pending={store.hasError}
        onSync={() => setPanel("sync")}
        onSettings={onSettings}
        onAgent={() => {
          if (agent) void navigate("library", true);
          else edit();
        }}
        onToggleSidebar={() => {
          nav.setPinned(!nav.pin);
        }}
        onToggleHome={() => {
          if(!reduced) setPassage("out");
          void navigate("home");
        }}
      />
  );
  return (
    <div className="studio-shell studio-library" inert={passage !== null} data-passage={passage??undefined}>
      <StudioNotice retryRead={store.retryRead} />
      {settings && <StudioSettings request={settings} dismiss={() => setSettings(undefined)} />}
      {!agent && titlebar()}
      {agent ? (
        <AgentPage
          titlebar={titlebar}
          openSettings={openSettings}
          items={library?.items ?? []}
          beforeLeave={beforeLeave}
          refreshLibrary={refresh}
          input={agentInput}
          save={save}
          added={showSavedCollection}
        />
      ) : (
        <>
          {(homeMode || homeVisited || passage) && (
            <StudioHome entry={entry} inactive={!homeMode && !passage} passage={passage}
              onDone={finishPassage} onEnter={handleEnterFromHome}
              onStartup={entry === "preparing" ? presentPortal : undefined} />
          )}
          {/* Paint the gallery behind the opaque home before the first flight.
              Keep it out of navigation and hit testing until the route changes. */}
          <motion.div
            key="studio-workspace"
            inert={homeMode}
            aria-hidden={homeMode || undefined}
            className="studio-workspace"
            data-searching={Boolean(searchQuery.trim()) || undefined}
            initial={preparingWindow || homeMode || passage || reduced ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            style={{
              gridTemplateColumns: [
                nav.pin ? "var(--library-sidebar-width)" : "0px",
                "minmax(0, 1fr)",
              ].join(" "),
            }}
          >
            <aside
              id="library-navigation"
              ref={nav.panel}
              inert={sidebarCollapsed}
              className={cn(
                "studio-sidebar",
                !nav.pin && "side-overlay",
                !nav.pin && sidebarCollapsed && "is-collapsed",
              )}
              aria-hidden={sidebarCollapsed || undefined}
            >
              <nav className="studio-nav" aria-label="素材分类">
                {categoryRows.map(({ entry, count, active }) => (
                  <motion.button
                    key={entry.id}
                    type="button"
                    className={cn("studio-nav-item", active && "is-active")}
                    data-category={entry.id}
                    aria-label={entry.label}
                    aria-current={active ? "page" : undefined}
                    whileTap={{ scale: 0.98 }}
                    transition={SPRING_BOUNCY}
                    onClick={() => handleSelectCategory(entry)}
                  >
                    {active && (
                      <motion.span
                        layoutId="nav-active-pill"
                        className="studio-nav-pill"
                        transition={SPRING_BOUNCY}
                      />
                    )}
                    <span className="studio-nav-icon">
                      <entry.Icon size={15} strokeWidth={1.7} aria-hidden="true" />
                    </span>
                    <span className="studio-nav-label">{entry.label}</span>
                    <span className="studio-nav-count" aria-hidden="true">
                      {count}
                    </span>
                  </motion.button>
                ))}
              </nav>

              {!isTauri() && (
                <div className="studio-sidebar-footer">
                  <div className="studio-cloud-status" role="status" data-state="local">
                    <CloudOff size={14} aria-hidden="true" />
                    <span>未连接云端</span>
                  </div>
                </div>
              )}
            </aside>

            <main className="studio-gallery">
              <div className="library-mast">
                <div className="library-heading">
                  <h1>{trash ? "废纸篓" : category.id === "all" ? "画廊" : category.label}</h1>
                </div>
                {!nav.open && (
                  <CategorySwitcher rows={categoryRows} onSelect={handleSelectCategory} />
                )}
              </div>
              <div className="library-bottom">
                {batch.length > 0 && !trash && <div className="batch-tools">
                  <button onClick={() => setPicked(new Set(filteredItems.map(item => item.id)))}>全选</button>
                  <button onClick={() => setOrganize(batch)}>整理 {batch.length} 项</button>
                  <button aria-label="取消多选" onClick={() => setPicked(new Set())}><X size={16}/></button>
                </div>}
                <nav ref={attachDockHover} className="library-dock" aria-label="画廊工具">
                  {store.retryRead && (
                    <button className="library-retry" aria-label="重试读取" title="重试读取" onClick={store.retryRead.run}>
                      <RotateCcw />
                    </button>
                  )}
                  <button
                    ref={searchButton}
                    aria-label="搜索"
                    title="搜索 Ctrl K"
                    aria-expanded={panel === "search"}
                    aria-pressed={panel === "search" || !!searchQuery.trim()}
                    onClick={() => setPanel(panel === "search" ? null : "search")}
                  >
                    <Search />
                  </button>
                  <button
                    aria-label="只看收藏"
                    title="收藏"
                    aria-pressed={category.id === "favorites"}
                    onClick={() => category.id === "favorites" ? returnToBrowse() : handleSelectCategory(categories[6])}
                  >
                    <Bookmark />
                  </button>
                  <button
                    ref={filterButton}
                    aria-label="筛选和排序"
                    title="筛选和排序"
                    aria-expanded={panel === "filters"}
                    aria-pressed={panel === "filters" || techFilter !== "all" || tierFilter !== "all"}
                    onClick={() => setPanel(panel === "filters" ? null : "filters")}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <path className="dock-sliders" d="M3 5H10 M14 5H21 M14 3V7 M3 12H8 M12 12H21 M8 10V14 M3 19H12 M16 19H21 M16 17V21" />
                    </svg>
                  </button>
                  <button
                    aria-label="废纸篓"
                    title="废纸篓"
                    aria-pressed={trash}
                    onClick={() => {
                      if (trash) return returnToBrowse();
                      previousBrowse.current ??= {
                        category, query: searchQuery, tech: techFilter, tier: tierFilter,
                        sort: sortMode, scroll: scrollArea.current?.scrollTop ?? 0,
                      };
                      setCategory(categories[0]);
                      clearFilters();
                      setPanel(null);
                      setPicked(new Set());
                      setTrash(true);
                    }}
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <path d="M10 11v6 M14 11v6 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                      <path className="dock-lid" d="M3 6h18 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                    </svg>
                  </button>
                  <button
                    aria-label="收集素材"
                    title="收集素材"
                    className="collect-button"
                    onClick={() => setPanel("collect")}
                  >
                    <Plus />
                  </button>
                </nav>
                {(panel === "search" || (!panel && searchQuery.trim())) && (
                  <div className="gallery-topbar" data-compact={panel !== "search"}>
                    {panel === "search" ? (
                      <label className="gallery-search">
                        <Search size={16} aria-hidden="true" />
                        <input
                          ref={searchInputRef}
                          type="search"
                          value={searchQuery}
                          onChange={event => setSearchQuery(event.target.value)}
                          onKeyDown={event => {
                            if (event.key === "Enter" && !event.nativeEvent.isComposing) setPanel(null);
                          }}
                          placeholder="搜索素材"
                          aria-label="搜索素材"
                        />
                      </label>
                    ) : (
                      <button className="search-keyword" type="button" onClick={() => setPanel("search")}>
                        <Search size={16} aria-hidden="true" /><span>{searchQuery.trim()}</span>
                      </button>
                    )}
                    <button type="button" className="gallery-search-clear" aria-label="清除搜索"
                      onClick={() => {setSearchQuery(""); setPanel(null);}}>
                      <X size={15} aria-hidden="true" />
                    </button>
                  </div>
                )}
                {panel === "filters" && (
                  <div className="library-filter-menu">
                    <div className="gallery-view-switch" role="group" aria-label="视图">
                      {viewModes.map(({ id, label, Icon }) => {
                        const active = viewMode === id;
                        return (
                          <motion.button
                            key={id}
                            type="button"
                            className={cn("view-switch-btn", active && "is-active")}
                            whileTap={{ scale: 0.9 }}
                            transition={SPRING_BOUNCY}
                            onClick={() => {
                              chosenView.current = true;
                              setViewMode(id);
                              void setting("galleryView",id).catch(error => reportFailure("偏好保存失败",error));
                            }}
                            aria-label={label}
                            aria-pressed={active}
                            title={label}
                          >
                            {active && (
                              <motion.span
                                layoutId="view-mode-thumb"
                                className="view-switch-thumb"
                                transition={SPRING_BOUNCY}
                              />
                            )}
                            <Icon size={15} strokeWidth={1.7} aria-hidden="true" />
                            {label}
                          </motion.button>
                        );
                      })}
                    </div>
                    <div className="gallery-filters">
                      <div className="gallery-filter-pills">
                        {category.id !== "external" && (
                          <StudioSelect
                            value={tierFilter}
                            options={tierOptions}
                            ariaLabel="状态筛选" prefix={<><Filter size={15}/>状态</>}
                            onChange={setTierFilter}
                          />
                        )}

                        {availableTech.length > 0 && (
                          <StudioSelect
                            value={techFilter}
                            options={techOptions}
                            ariaLabel="技术栈筛选" prefix={<><CodeXml size={15}/>技术栈</>}
                            onChange={setTechFilter}
                          />
                        )}

                        {hasFilters && (
                          <button
                            type="button"
                            className="filter-reset-btn"
                            onClick={clearFilters}
                          >
                            重置
                          </button>
                        )}
                      </div>

                      <StudioSelect
                        value={sortMode}
                        options={sortOptions}
                        ariaLabel="排序" prefix={<><ArrowDownWideNarrow size={15}/>排序</>}
                        variant="plain"
                        align="right"
                        onChange={setSortMode}
                      />
                    </div>

                  </div>
                )}
              </div>
              <div className="gallery-scroll" ref={scrollArea} onScroll={contextMenu ? () => setContextMenu(null) : undefined}>
                {visibleItems.length === 0 ? (
                  <section className="paper-empty">{renderEmptyState()}</section>
                ) : (
                  <motion.ul
                    ref={windowed.grid} style={windowed.style} key={category.id}
                    className={cn("asset-grid", `is-${viewMode}`)}
                    initial={homeMode || reduced || passage ? false : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                  >
                    {windowed.slots.map(idx => {
                      const item = visibleItems[idx];
                      if (!isLibraryRecord(item)) {
                        return <DefaultArtwork key="sample" style={windowed.placement(idx)} list={viewMode === "list"}
                          preview={() => {
                            cancelHover();
                            closePreview();
                            setDetailKind("sample");
                          }}
                          remove={() => setConfirmRemoval(true)}
                        />;
                      }
                      const selected = item.id === selectedId;
                      const displayName = item.name;
                      const isRenaming = renamingCardId === item.id;
                      const playing = cardPreview && matchesAsset(item, cardPreview.intent.asset) ? cardPreview : null;
                      const manualPlaying = playing?.intent.slot === "card" ? playing : null;
                      const subtitle = (
                        category.id === "all" || category.id === "favorites"
                          ? [item.kind, ...item.technology.slice(0, 2)]
                          : item.technology.slice(0, 3)
                      ).join(" · ");
                      return (
                        <li key={item.id} style={windowed.placement(idx)} aria-setsize={visibleItems.length} aria-posinset={idx + 1}
                          data-picked={picked.has(item.id) || undefined}
                          onPointerEnter={(event) => startCardHover(event, item)}
                          onPointerLeave={() => leaveCard(item)}
                          onPointerCancel={() => leaveCard(item)}
                        >
                          <motion.article
                            className={cn(
                              "asset-card",
                              selected && "is-selected",
                              viewMode === "list" && "is-list",
                            )}
                            whileHover={reduced || viewMode === "list" || manualPlaying ? undefined : { y: -2 }}
                            whileTap={reduced || playing ? undefined : { scale: 0.985 }}
                            transition={SPRING_BOUNCY}
                            onClick={(event) => {
                              if (trash) return;
                              if (event.ctrlKey || event.metaKey || picked.size) {
                                cancelHover();
                                togglePicked(item.id);
                              } else handleSelectCard(item);
                            }}
                            onContextMenu={(event) => handleCardContextMenu(event, item)}
                          >
                            <motion.div
                              layout={!reduced}
                              layoutDependency={viewMode}
                              transition={{ layout: { duration: .46, ease: [.22, 1, .36, 1] } }}
                              className="asset-card-media"
                              ref={playing ? cardMediaRef : undefined}
                            >
                                <AssetCover item={item} displayName={displayName} index={idx} canLoad={!!library} />
                                {playing && <CardPreview preview={playing} title={displayName} />}
                            </motion.div>

                            <div className="asset-card-meta">
                              <div className="asset-card-text">
                                {isRenaming ? (
                                  <div
                                    className="card-rename-row"
                                    onClick={(event) => event.stopPropagation()}
                                  >
                                    <input
                                      ref={cardRenameInputRef}
                                      type="text"
                                      value={cardDraftName}
                                      maxLength={120}
                                      aria-label="重命名素材"
                                      onChange={(event) => setCardDraftName(event.target.value)}
                                      onBlur={() => commitCardRename()}
                                      onKeyDown={(event) => {
                                        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                                        if (event.key === "Enter") {
                                          event.preventDefault();
                                          commitCardRename();
                                        } else if (event.key === "Escape") {
                                          event.preventDefault();
                                          setRenamingCard(null);
                                        }
                                      }}
                                    />
                                    <button
                                      type="button"
                                      className="card-rename-confirm"
                                      aria-label="保存"
                                      onMouseDown={(event) => event.preventDefault()}
                                      onClick={() => commitCardRename()}
                                    >
                                      <Check size={12} strokeWidth={2} aria-hidden="true" />
                                    </button>
                                  </div>
                                ) : (
                                  <h3
                                    ref={selected ? selectedTitle : undefined}
                                    tabIndex={0}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") e.currentTarget.click();
                                    }}
                                    title={displayName}
                                  >
                                    {item.kind === "外部资源库" && (item.originalUrl || item.notionUrl
                                      ? <Link2 size={13} aria-label="链接"/> : <Image size={13} aria-label="图片"/>)}
                                    {displayName}
                                  </h3>
                                )}
                                <p>{subtitle}</p>
                              </div>

                              {!isRenaming && (
                                <div
                                  className="asset-card-right"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {trash ? (
                                    <button
                                      aria-label="恢复"
                                      onClick={() => updateItem(item, { trashed: false })}
                                    >
                                      <RotateCcw />
                                    </button>
                                  ) : (
                                    <>
                                      {canPreviewItem(item) && (
                                          <button
                                            aria-label={manualPlaying ? "停止" : "试用"}
                                            title={manualPlaying ? "停止" : "试用"}
                                            onClick={() => {
                                              if (manualPlaying) closePreview();
                                              else showPreview(item, "card");
                                            }}
                                          >
                                            {manualPlaying ? <Square /> : <Play />}
                                          </button>
                                        )}
                                      {item.revision && (
                                        <button
                                          aria-label={item.favorite ? "取消收藏" : "收藏"}
                                          aria-pressed={item.favorite}
                                          title={item.favorite ? "取消收藏" : "收藏"}
                                          onClick={() =>
                                            updateItem(item, { favorite: !item.favorite })
                                          }
                                        >
                                          <Bookmark
                                            fill={item.favorite ? "currentColor" : "none"}
                                          />
                                        </button>
                                      )}
                                      {(item.versionKey || item.originalUrl) && (
                                        <button
                                          aria-label="复制"
                                          title="复制"
                                          onClick={() => void readCode(item).catch(handleError)}
                                        >
                                          <Copy />
                                        </button>
                                      )}
                                      <button
                                        title="更多操作"
                                        aria-label="更多操作"
                                        onClick={(event) => handleCardContextMenu(event, item)}
                                      >
                                        <Ellipsis />
                                      </button>
                                    </>
                                  )}
                                </div>
                              )}
                            </div>
                          </motion.article>
                        </li>
                      );
                    })}
                  </motion.ul>
                )}
              </div>
            </main>

            {lightbox && detailItem && (
              <dialog
                className="detail-lightbox"
                ref={showDetails}
                aria-label={detailKind === "sample" ? "素材详情" : "组件详情"}
                onKeyDown={event => {
                  if (event.defaultPrevented || detailKind !== "record" || (event.key !== "ArrowLeft" && event.key !== "ArrowRight") ||
                      event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing ||
                      (event.target as Element).closest("input,textarea,select,[contenteditable=true],.cover-zoom,.fullscreen-overlay")) return;
                  const next = filteredItems[selectedIndex + (event.key === "ArrowRight" ? 1 : -1)];
                  if (!next) return;
                  event.preventDefault();
                  event.currentTarget.querySelector<HTMLElement>(".workbench-title-text")?.focus({ preventScroll: true });
                  if (workbenchPreview && canPreviewItem(next)) showPreview(next);
                  else handleSelectCard(next);
                }}
                onCancel={exitPreview}
                onClick={event => { if (event.target === event.currentTarget) exitPreview(); }}
              >
                {detailKind === "sample" ? <ArtworkDetails dismiss={exitPreview} /> : workbench}
              </dialog>
            )}
          </motion.div>
        </>
      )}
      {organize && <Organize items={organize} save={item => save(item)}
        close={() => {setOrganize(undefined); setPicked(new Set());}}
        remove={() => {setRemoveTarget(organize); setOrganize(undefined);}} />}
      {editingCover && <CoverEditor file={editingCover.file} close={() => setEditingCover(undefined)}
        save={cover => save({...editingCover.item,cover})} />}
      {confirmRemoval && <Sheet title="删除默认作品" close={()=>setConfirmRemoval(false)}>
        <div className="settings-body">
          <p>删除《{sampleArtwork.name}》后，穿越星空将直接进入画廊。</p>
          <button className="studio-btn-primary" onClick={async () => {
            try {
              await setting("entryArtworkRemoved", "1");
              setDefaultArt(false);
              setConfirmRemoval(false);
            }catch(error){reportFailure("偏好保存失败",error)}
          }}>确认删除</button>
        </div>
      </Sheet>}
      {removeTarget && (
        <Sheet title="移到废纸篓" close={() => { if (!deleting) setRemoveTarget(undefined); }}>
          <div className="settings-body">
            <p data-studio-content="user">{removeTarget.length === 1 ? removeTarget[0].name : removeTarget.length + " 项素材"}</p>
            <button className="studio-btn-outline" disabled={deleting} onClick={() => void removeItems(removeTarget,true)}>
              仅从本机移除
            </button>
            {store.sync.view.enabled && <button className="studio-btn-outline" disabled={deleting}
              onClick={() => void removeItems(removeTarget,false)}>同步移到废纸篓</button>}
          </div>
        </Sheet>
      )}
      {panel === "collect" && <Collect create={task => {
        setAgentInput({ task });
        void navigate("agent", true);
      }} initialKind={category.label} save={save} close={() => setPanel(null)} showSaved={id => {
        if (location.hash === "#/library") showSavedCollection(id);
        else setPanel(current => current === "collect" ? null : current);
      }} />}
      {panel === "sync" && (
        <Suspense fallback={null}>
          <SyncPanel store={store} close={() => setPanel(null)} />
        </Suspense>
      )}
      {sourceView !== undefined && (
        <Sheet title="组件代码" close={() => setSourceView(undefined)}>
          <pre>{sourceView}</pre>
          <button
            className="studio-btn-primary"
            onClick={() =>
              void copyText(sourceView)
                .then(() => reportSuccess("已复制"))
                .catch(handleError)
            }
          >
            复制代码
          </button>
        </Sheet>
      )}
      <input
        hidden
        type="file"
        ref={coverInput}
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={(event) => {
          const file = event.target.files?.[0],
            target = coverTarget.current;
          event.target.value = "";
          if (file && target) setEditingCover({item:target,file});
        }}
      />
      <StudioContextMenu
        menu={menuItem ? contextMenu : null}
        onClose={() => setContextMenu(null)}
        onPreview={() => { if (menuItem) showPreview(menuItem); }}
        onStopPreview={closePreview}
        onRename={() => { if (menuItem) beginCardRename(menuItem); }}
        onCopy={() => {
          if (!menuItem) return;
          const variant = menuItem.id === selectedItem?.id ? selectedVariant : undefined;
          void copyText(buildAgentInstruction(menuItem, menuItem.name, assetsRepository, variant))
            .then(() => reportSuccess("已复制"))
            .catch(error => reportFailure("复制失败", error));
        }}
      >
        {menuItem?.revision && !trash && (
          <>
            <button role="menuitem" className="studio-context-item"
              onClick={() => { setContextMenu(null); setOrganize([menuItem]); }}>
              <Tags size={14}/>整理素材
            </button>
            <button role="menuitem" className="studio-context-item"
              onClick={() => { setContextMenu(null); togglePicked(menuItem.id); }}>
              <CheckSquare size={14}/>{picked.has(menuItem.id) ? "取消选择" : "多选"}
            </button>
            <button
              role="menuitem"
              className="studio-context-item"
              onClick={() => {
                setContextMenu(null);
                edit(menuItem);
              }}
            >
              <WandSparkles size={14} />
              微调组件
            </button>
            <button
              role="menuitem"
              className="studio-context-item"
              onClick={() => {
                coverTarget.current = menuItem;
                setContextMenu(null);
                coverInput.current?.click();
              }}
            >
              <Image size={14} />
              更换封面
            </button>
            {menuItem.versionKey && (
              <>
                <button
                  role="menuitem"
                  className="studio-context-item"
                  onClick={() => {
                    setContextMenu(null);
                    void readCode(menuItem, true).catch(handleError);
                  }}
                >
                  <CodeXml size={14} />
                  查看代码
                </button>
                <button
                  role="menuitem"
                  className="studio-context-item"
                  onClick={() => {
                    setContextMenu(null);
                    void exportPack(menuItem).catch(handleError);
                  }}
                >
                  <Archive size={14} />
                  导出素材包
                </button>
              </>
            )}
            <button
              role="menuitem"
              className="studio-context-item"
              onClick={() => {
                setContextMenu(null);
                if (store.sync.view.enabled) setRemoveTarget([menuItem]);
                else void updateItem(menuItem, { trashed: true }, true);
              }}
            >
              <Trash2 size={14} />
              移到废纸篓
            </button>
          </>
        )}
      </StudioContextMenu>
    </div>
  );
}

/**
 * @author: @kokonutui
 * @description: Stacked Empty State
 * @version: 1.0.0
 * @date: 2026-11-28
 * @license: MIT
 * @website: https://kokonutui.com
 * @github: https://github.com/kokonut-labs/kokonutui
 */

function StackedCards() {
  return (
    <span aria-hidden="true" className="paper-stack">
      <span className="paper-type" />
      <span className="paper-grid" />
      <span className="paper-print">
        <svg viewBox="0 0 150 104" fill="none">
          <circle cx="94" cy="36" r="11" fill="var(--studio-accent)" />
          {Array.from({ length: 9 }, (_, i) => (
            <path
              key={i}
              d={`M0 ${52 + 4*i} Q28 ${29 + 4*i} 67 ${55 + 3*i} T150 ${44 + 5*i}`}
              stroke="#928778"
              opacity={0.86 - i * 0.055}
              strokeWidth="1.2"
            />
          ))}
        </svg>
      </span>
    </span>
  );
}
