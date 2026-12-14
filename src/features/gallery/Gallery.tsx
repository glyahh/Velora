import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { FailureNotice, reportFailure } from "@/components/studio/FailureNotice";
import {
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
import { AnimatePresence, motion } from "motion/react";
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
import { StudioHome, type HomeEntry } from "@/components/studio/StudioHome";
import { StudioSelect } from "@/components/studio/StudioSelect";
import { WindowTitlebar } from "@/components/studio/WindowTitlebar";
import { cn } from "@/lib/utils";
import { useCatalog, type CatalogItem } from "./catalog";
import { useNavigation, useStudioRoute } from "./navigation";
import { componentCode, readFiles, decode } from "./packages";
import { Collect, imageData, Sheet } from "./LibraryTools";
import { warmHorizon } from "./AgentHorizon";
import { AgentPage, type AgentInput } from "./AgentPage";
import { zipSync } from "fflate";
import { invoke } from "@tauri-apps/api/core";
import "./studio-library.css";
import { captureFrame } from "./reference";
import {
  assetErrorMessage,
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

function belongsToCategory(item: CatalogItem, category: Category) {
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

function compareRecentlyEdited(a: CatalogItem, b: CatalogItem) {
  return b.lastEdited.localeCompare(a.lastEdited);
}

type AssetDetails = {
  asset: AssetRef;
  result: { variants: AssetVariant[] } | { error: string };
};

function CardPreview({ preview, title }: { preview: PreviewState; title: string }) {
  if (preview.kind === "ready") {
    return (
      <PreviewFrame
        className="asset-card-preview-frame"
        title={`${title} 卡片预览`}
        url={preview.ticket.url}
        interactive={preview.intent.slot !== "hover"}
      />
    );
  }
  return (
    <div className="stage-message" role="status">
      {preview.kind === "loading" ? "正在加载…" : "预览失败"}
    </div>
  );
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
    if (event.key !== "Escape") return;
    close();
    if (expanded) trigger.current?.focus({ preventScroll: true });
  });

  useEffect(() => {
    function pointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close();
    }
    window.addEventListener("pointerdown", pointerDown, true);
    window.addEventListener("keydown", keyDown);
    window.addEventListener("blur", close);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("pointerdown", pointerDown, true);
      window.removeEventListener("keydown", keyDown);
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
  const [entry, setEntry] = useState<HomeEntry>(() =>
    isTauri() ? "preparing" : "launch",
  );

  useEffect(() => {
    if (!isTauri()) return;
    // Let WebView2 paint the first route before exposing the native window.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const reveal = () =>
          setEntry((current) => (current === "preparing" ? "launch" : current));
        void getCurrentWindow().show().then(reveal, reveal);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (!homeMode) setEntry("home");
  }, [homeMode]);

  const agent = view === "agent";
  useEffect(warmHorizon, []);
  const [agentInput, setAgentInput] = useState<AgentInput>();
  const [lightbox, setLightbox] = useState(false);
  const [toast, setToast] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const coverInput = useRef<HTMLInputElement>(null);
  const coverTarget = useRef<CatalogItem | null>(null);
  const [sourceView, setSourceView] = useState<string>();
  const [removeTarget, setRemoveTarget] = useState<CatalogItem>();
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(""), 2600);
    return () => clearTimeout(timer);
  }, [toast]);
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

  const nav = useNavigation(
    homeMode || agent || lightbox || Boolean(panel || contextMenu || sourceView),
  );
  const sidebarCollapsed = !nav.open;
  const [inspectorCollapsed, setInspectorCollapsed] = useState(true);
  const [inspectorWidth, setInspectorWidth] = useState(392);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const cardRenameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!renamingCardId) return;
    const input = cardRenameInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [renamingCardId]);

  const handleSelectCategory = useCallback((next: Category, query = "") => {
    setTrash(false);
    setSearchQuery(query);
    setPanel(query ? "search" : null);
    setCategory(next);
    setTechFilter("all");
    setTierFilter("all");
    void navigate("library");
  }, [navigate]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing && !document.querySelector("dialog[open]")) {
        setPanel(null);
        if (agent && !event.defaultPrevented && !event.repeat &&
          (event.target === document.body || event.target instanceof HTMLTextAreaElement) &&
          document.querySelector('.studio-agent[data-horizon="idle"]') &&
          !document.querySelector('.engine-board, .draft-actions, [role="menu"]')) {
          void navigate("library", true);
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (agent || document.querySelector("dialog[open]")) return;
        if (homeMode) handleSelectCategory(categories[0]);
        setPanel("search");
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [homeMode, agent, handleSelectCategory, navigate]);

  const handleRenameAsset = (original: CatalogItem, nextName: string) => {
    if (!library?.items.some(row => row.id === original.id && row.revision === original.revision)) {
      reportFailure("素材已更新", "请核对后再重命名");
      return;
    }
    const name = nextName.trim();
    if (name && name !== original.name) {
      void save({ ...original, name }).catch(handleError);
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
  const toggleItem = (item: CatalogItem, changes: Partial<CatalogItem>) => {
    void save({ ...item, ...changes }).catch(handleError);
  };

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

  const categoryCounts = useMemo(() => categories.map(entry => ({
    entry,
    count: activeItems.filter(item => belongsToCategory(item, entry)).length,
  })), [activeItems]);
  const categoryRows = categoryCounts.map(({ entry, count }) => ({
    entry,
    count,
    active: !trash && entry.id === category.id,
  }));

  const categoryItems = useMemo(
    () => activeItems.filter((item) => belongsToCategory(item, category)),
    [activeItems, category],
  );

  const availableTech = useMemo(() => {
    const set = new Set<string>();
    for (const item of categoryItems) {
      for (const tech of item.technology) set.add(tech);
    }
    return [...set].sort((a, b) => a.localeCompare(b, "en"));
  }, [categoryItems]);

  const filteredItems = useMemo(() => {
    const keyword = searchQuery.trim().toLowerCase();
    return categoryItems
      .filter((item) => {
        if (techFilter !== "all" && !item.technology.includes(techFilter)) {
          return false;
        }
        if (tierFilter === "official" && !isOfficial(item)) return false;
        if (tierFilter === "candidate" && (isOfficial(item) || item.kind === "外部资源库")) {
          return false;
        }
        if (!keyword) return true;
        return (
          item.name.toLowerCase().includes(keyword) ||
          item.kind.toLowerCase().includes(keyword) ||
          item.technology.some((t) => t.toLowerCase().includes(keyword)) ||
          item.tags.some((t) => t.toLowerCase().includes(keyword))
        );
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
    if (homeMode || !selectedAssetId || !selectedVersionKey) return;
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
  }, [selectedAssetId, selectedVersionKey, detailsAttempt, homeMode]);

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
  const cardsVisible = libraryVisible && viewMode !== "list";
  const {
    cardPreview, workbenchPreview, manualPreview, play, stop: closePreview,
    startHover, cancelHover, leaveCard, cardMediaRef,
  } = usePreviewPlayback({
    filteredItems, selected: selectedItem, cardsVisible, workbenchVisible: libraryVisible && !inspectorCollapsed,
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

  const startCardHover = (event: ReactPointerEvent<HTMLLIElement>, item: CatalogItem) => {
    if (
      !cardsVisible ||
      (panel && panel !== "search") ||
      lightbox ||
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

    const variantId = item.id === selectedId ? selectedVariant?.id : undefined;
    startHover({ id: item.id, versionKey: item.versionKey }, variantId);
  };

  const showPreview = (
    item: CatalogItem,
    slot: "card" | "workbench" = "workbench",
    variantId = item.id === selectedItem?.id ? (selectedVariant?.id ?? null) : null,
  ) => {
    if (trash || !item.versionKey) return;
    setSelectedId(item.id);
    if (slot === "workbench" && inspectorCollapsed) setInspectorCollapsed(false);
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

  const handleEnterFromHome = (categoryId: string, initialQuery?: string) => {
    const found = categories.find((entry) => entry.id === categoryId) ?? categories[0];
    handleSelectCategory(found, initialQuery);
  };

  const handleSelectCard = (item: CatalogItem) => {
    cancelHover();
    if (selectedId !== item.id && manualPreview) {
      closePreview();
    }
    setSelectedId(item.id);
    if (inspectorCollapsed) setInspectorCollapsed(false);
  };

  const handleCardContextMenu = (event: ReactMouseEvent<HTMLElement>, item: CatalogItem) => {
    event.preventDefault();
    event.stopPropagation();
    if (trash) return;
    cancelHover();
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      itemId: item.id,
      canPreview: canPreviewItem(item),
      isPreviewing: Boolean(manualPreview && matchesAsset(item, manualPreview.intent.asset)),
    });
  };

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = inspectorWidth;

    const onMove = (moveEvent: PointerEvent) => {
      const delta = startX - moveEvent.clientX;
      const clamped = Math.max(
        340,
        Math.min(680, window.innerWidth - (nav.pin ? 224 : 0) - 330, startWidth + delta),
      );
      setInspectorWidth(clamped);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("is-resizing");
    };

    document.body.classList.add("is-resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const homeCategories = useMemo(
    () => categoryCounts.map(({ entry, count }) => ({ ...entry, count })),
    [categoryCounts],
  );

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
      return <button type="button" className="studio-btn-outline" onClick={clearFilters}>清除筛选</button>;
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
    setLightbox(false);
    setInspectorCollapsed(true);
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
  useEffect(() => {
    if (!lightbox) return;
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, [lightbox]);
  useEffect(() => {
    if (lightbox && !selectedItem) exitPreview();
  }, [selectedItem, lightbox, exitPreview]);
  function added(id: string) {
    handleSelectCategory(categories[0]);
    setSortMode("recent");
    setSelectedId(id);
    setToast("已保存到组件库");
  }
  function edit(item?: CatalogItem) {
    const variant = item?.id === selectedId ? selectedVariant : undefined;
    setAgentInput(item ? { item, variant } : undefined);
    void navigate("agent", !item);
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
        setLightbox(true);
        showPreview(item);
        return;
      }
      const code = await componentCode(item, chosen?.id);
      if (open) {
        setSourceView(code);
        return;
      }
      await copyText(code);
    }
    setToast("已复制");
  }
  async function exportPack(item: CatalogItem) {
    const files = await readFiles(item);
    const bytes = zipSync(
      Object.fromEntries(Object.entries(files).map(([name, raw]) => [name, decode(raw)])),
    );
    const encoded = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = reject;
      reader.readAsDataURL(new Blob([new Uint8Array(bytes)]));
    });
    const path = await invoke<string>("export_package", { encoded });
    setToast("已导出到 " + path);
  }
  const workbench = (
    <PreviewWorkbench
      item={selectedItem}
      displayName={selectedItem ? selectedItem.name : ""}
      assetsRepository={assetsRepository}
      itemIndex={Math.max(0, selectedIndex)}
      canPreview={!trash && !!selectedItem && canPreviewItem(selectedItem)}
      preview={workbenchPreview}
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
    />
  );
  const titlebar = (agentTools?: ReactNode, workName?: string, onHome?: () => void, previewControl?: ReactNode) => (
      <WindowTitlebar
        agentTools={agentTools}
        onAgentHome={onHome}
        previewControl={previewControl}
        workName={workName}
        sidebarCollapsed={sidebarCollapsed}
        inspectorCollapsed={inspectorCollapsed}
        homeMode={homeMode}
        pinned={nav.pin}
        agent={agent}
        syncOpen={panel === "sync"}
        syncPhase={store.sync.view.phase}
        pending={store.hasError}
        onSync={() => setPanel("sync")}
        onAgent={() => {
          if (agent) void navigate("library", true);
          else edit();
        }}
        onToggleSidebar={() => {
          if (homeMode) handleSelectCategory(categories[0]);
          nav.setPinned(homeMode || !nav.pin);
        }}
        onToggleInspector={() => {
          if (homeMode) handleSelectCategory(categories[0]);
          setInspectorCollapsed((value) => !value);
        }}
        onToggleHome={() => {
          if (homeMode) {
            handleSelectCategory(categories[0]);
            return;
          }
          void navigate("home");
        }}
      />
  );
  return (
    <div className="studio-shell studio-library">
      <FailureNotice />
      {!agent && titlebar()}
      {agent ? (
        <AgentPage
          titlebar={titlebar}
          items={library?.items ?? []}
          beforeLeave={beforeLeave}
          input={agentInput}
          save={save}
          added={added}
        />
      ) : (
        <AnimatePresence mode="wait">
          {homeMode ? (
            <StudioHome
              key="studio-home"
              entry={entry}
              categories={homeCategories}
              onEnterCategory={handleEnterFromHome}
            />
          ) : (
            <motion.div
              key="studio-workspace"
              className="studio-workspace"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              style={{
                gridTemplateColumns: [
                  nav.pin ? "var(--library-sidebar-width)" : "0px",
                  "minmax(0, 1fr)",
                  inspectorCollapsed || lightbox ? "0px" : `1px ${inspectorWidth}px`,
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
                  sidebarCollapsed && "is-collapsed",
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
                    <h1>{trash ? "废纸篓" : category.id === "all" ? "组件库" : category.label}</h1>
                  </div>
                  {!nav.open && (
                    <CategorySwitcher rows={categoryRows} onSelect={handleSelectCategory} />
                  )}
                </div>
                <div className="library-bottom">
                  <nav ref={attachDockHover} className="library-dock" aria-label="组件库工具">
                    <button
                      aria-label="搜索"
                      title="搜索 Ctrl K"
                      aria-pressed={panel === "search"}
                      onClick={() => setPanel(panel === "search" ? null : "search")}
                    >
                      <Search />
                    </button>
                    <button
                      aria-label="只看收藏"
                      title="收藏"
                      aria-pressed={category.id === "favorites"}
                      onClick={() =>
                        handleSelectCategory(
                          category.id === "favorites" ? categories[0] : categories[6],
                        )
                      }
                    >
                      <Bookmark />
                    </button>
                    <button
                      aria-label="筛选和排序"
                      title="筛选和排序"
                      aria-pressed={panel === "filters"}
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
                        handleSelectCategory(categories[0]);
                        setTrash(!trash);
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
                  {panel === "search" && (
                    <>
                      <div className="gallery-topbar">
                        <label className="gallery-search">
                          <Search size={14} strokeWidth={1.7} aria-hidden="true" />
                          <input
                            ref={searchInputRef}
                            autoFocus
                            type="search"
                            value={searchQuery}
                            onChange={(event) => setSearchQuery(event.target.value)}
                            placeholder="搜索"
                            aria-label="搜索素材"
                          />
                          {searchQuery && (
                            <button
                              type="button"
                              className="gallery-search-clear"
                              onClick={() => setSearchQuery("")}
                              aria-label="清空"
                            >
                              <X size={13} strokeWidth={1.8} aria-hidden="true" />
                            </button>
                          )}
                        </label>
                      </div>
                    </>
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
                              onClick={() => setViewMode(id)}
                              aria-label={label}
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
                              ariaLabel="状态筛选"
                              onChange={setTierFilter}
                            />
                          )}

                          {availableTech.length > 0 && (
                            <StudioSelect
                              value={techFilter}
                              options={techOptions}
                              ariaLabel="技术栈筛选"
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
                          ariaLabel="排序"
                          variant="plain"
                          align="right"
                          onChange={setSortMode}
                        />
                      </div>
                    </div>
                  )}
                </div>
                <div className="gallery-scroll">
                  {filteredItems.length === 0 ? (
                    <section className="paper-empty">{renderEmptyState()}</section>
                  ) : (
                    <motion.ul
                      key={`${category.id}-${viewMode}`}
                      className={cn("asset-grid", `is-${viewMode}`)}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                    >
                      {filteredItems.map((item, idx) => {
                        const selected = item.id === selectedId;
                        const displayName = item.name;
                        const isRenaming = renamingCardId === item.id;
                        const playing = cardPreview && matchesAsset(item, cardPreview.intent.asset) ? cardPreview : null;
                        const manualPlaying = playing?.intent.slot === "card" ? playing : null;
                        const isHoverPlaying = playing?.intent.slot === "hover";
                        const subtitle = (
                          category.id === "all" || category.id === "favorites"
                            ? [item.kind, ...item.technology.slice(0, 2)]
                            : item.technology.slice(0, 3)
                        ).join(" · ");
                        return (
                          <li
                            key={item.id}
                            onPointerEnter={(event) => startCardHover(event, item)}
                            onPointerLeave={() => leaveCard(item)}
                          >
                            <motion.article
                              className={cn(
                                "asset-card",
                                selected && "is-selected",
                                viewMode === "list" && "is-list",
                              )}
                              whileHover={{ y: viewMode === "list" || manualPlaying ? 0 : -2 }}
                              whileTap={playing ? undefined : { scale: 0.985 }}
                              transition={SPRING_BOUNCY}
                              onClick={() => {
                                if (trash) return;
                                if (isHoverPlaying) {
                                  showPreview(item, "card");
                                } else {
                                  handleSelectCard(item);
                                  setLightbox(true);
                                  if (canPreviewItem(item)) showPreview(item);
                                }
                              }}
                              onContextMenu={(event) => handleCardContextMenu(event, item)}
                            >
                              {viewMode !== "list" && (
                                <div
                                  className="asset-card-media"
                                  ref={playing ? cardMediaRef : undefined}
                                >
                                  {(!playing || isHoverPlaying) && (
                                    <AssetCover
                                      item={item}
                                      displayName={displayName}
                                      index={idx}
                                      canLoad={!!library}
                                    />
                                  )}
                                  {playing && <CardPreview preview={playing} title={displayName} />}
                                </div>
                              )}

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
                                      tabIndex={0}
                                      onKeyDown={(e) => {
                                        if (e.key === "Enter") e.currentTarget.click();
                                      }}
                                      onDoubleClick={(event) => {
                                        event.stopPropagation();
                                        beginCardRename(item);
                                      }}
                                      title={displayName}
                                    >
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
                                        onClick={() => toggleItem(item, { trashed: false })}
                                      >
                                        <RotateCcw />
                                      </button>
                                    ) : (
                                      <>
                                        {viewMode !== "list" &&
                                          canPreviewItem(item) && (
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
                                            title="收藏"
                                            onClick={() =>
                                              toggleItem(item, { favorite: !item.favorite })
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

              {!inspectorCollapsed && !lightbox && (
                <div
                  className="studio-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="调整预览宽度"
                  onPointerDown={startResize}
                />
              )}

              {!inspectorCollapsed && !lightbox && workbench}
              {lightbox && (
                <dialog
                  className="detail-lightbox"
                  ref={dialog}
                  aria-label="组件详情"
                  onCancel={exitPreview}
                >
                  <div className="detail-actions">
                    <strong>{selectedItem && selectedItem.name}</strong>
                    {selectedItem?.revision && (
                      <button
                        title="微调组件"
                        aria-label="微调组件"
                        onClick={() => edit(selectedItem)}
                      >
                        <WandSparkles />
                      </button>
                    )}
                    {selectedItem?.versionKey && (
                      <button
                        title={variants.length && !selectedVariant ? "先选择款式" : "复制代码"}
                        disabled={!!variants.length && !selectedVariant}
                        aria-label="复制代码"
                        onClick={() => void readCode(selectedItem).catch(handleError)}
                      >
                        <Copy />
                      </button>
                    )}
                    {selectedItem?.revision && workbenchPreview?.kind === "ready" && (
                      <button
                        aria-label="用当前帧做封面"
                        title="用当前帧做封面"
                        onClick={() => {
                          const frame = dialog.current?.querySelector("iframe");
                          if (frame)
                            void captureFrame(frame)
                              .then((cover) => save({ ...selectedItem, cover }))
                              .then(() => setToast("已更新封面"))
                              .catch(handleError);
                        }}
                      >
                        <Image />
                      </button>
                    )}
                    <button title="关闭" aria-label="关闭详情" onClick={exitPreview}>
                      <X />
                    </button>
                  </div>
                  {workbench}
                </dialog>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      )}
      {removeTarget && (
        <Sheet title="移到废纸篓" close={() => setRemoveTarget(undefined)}>
          <div className="settings-body">
            <p>{removeTarget.name}</p>
            <button
              className="studio-btn-outline"
              onClick={() => {
                void save({ ...removeTarget, trashed: true }, undefined, true).catch(handleError);
                setRemoveTarget(undefined);
              }}
            >
              仅从本机移除
            </button>
            <button
              className="studio-btn-outline"
              onClick={() => {
                toggleItem(removeTarget, { trashed: true });
                setRemoveTarget(undefined);
              }}
            >
              同步移到废纸篓
            </button>
          </div>
        </Sheet>
      )}
      {panel === "collect" && <Collect save={save} close={() => setPanel(null)} added={added} />}
      {panel === "sync" && (
        <Suspense fallback={null}>
          <SyncPanel store={store} close={() => setPanel(null)} />
        </Suspense>
      )}
      {toast && (
        <div className="library-toast" role="status">
          {toast}
        </div>
      )}
      {sourceView !== undefined && (
        <Sheet title="组件代码" close={() => setSourceView(undefined)}>
          <pre>{sourceView}</pre>
          <button
            className="studio-btn-primary"
            onClick={() =>
              void copyText(sourceView)
                .then(() => setToast("已复制"))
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
          if (file && target)
            void imageData(file)
              .then((cover) => toggleItem(target, { cover }))
              .catch(handleError);
        }}
      />
      <StudioContextMenu
        menu={contextMenu}
        onClose={() => setContextMenu(null)}
        onPreview={() => { if (menuItem) showPreview(menuItem); }}
        onStopPreview={closePreview}
        onRename={() => { if (menuItem) beginCardRename(menuItem); }}
        onCopy={() => {
          if (!menuItem) return;
          const variant = menuItem.id === selectedItem?.id ? selectedVariant : undefined;
          void copyText(buildAgentInstruction(menuItem, menuItem.name, assetsRepository, variant))
            .catch(() => undefined);
        }}
      >
        {menuItem?.revision && !trash && (
          <>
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
                if (store.sync.view.enabled) setRemoveTarget(menuItem);
                else void save({ ...menuItem, trashed: true }, undefined, true).catch(handleError);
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
