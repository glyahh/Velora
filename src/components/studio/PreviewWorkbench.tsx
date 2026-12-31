import { reportFailure } from "./StudioNotice";
import {
  Check,
  Copy,
  Maximize2,
  Minimize2,
  Monitor,
  Pencil,
  Play,
  RotateCcw,
  Smartphone,
  Square,
  Bookmark,
  Tablet,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { AssetCover } from "@/components/studio/AssetCover";
import { GlyphBackground } from "@/components/ui/backgrounds-glyph";
import type { CatalogItem } from "@/features/gallery/catalog";
import {
  assetErrorMessage,
  isPreviewSwitching,
  matchesAsset,
  readVariantSnippet,
  type AssetVariant,
  type PreviewState,
  type PreviewTicket,
} from "@/features/gallery/preview";
import { cn } from "@/lib/utils";

type ViewportMode = "desktop" | "tablet" | "mobile";
const detailTabs = [
  { id: "prompt", label: "指令" },
  { id: "files", label: "文件" },
  { id: "source", label: "来源" },
] as const;
type DetailTab = (typeof detailTabs)[number]["id"];

interface PreviewWorkbenchProps {
  item: CatalogItem | null;
  displayName: string;
  assetsRepository: string | null;
  itemIndex: number;
  canPreview: boolean;
  preview: PreviewState | null;
  onPresented: (ticket: PreviewTicket) => void;
  variants: readonly AssetVariant[];
  selectedVariant?: AssetVariant;
  detailsError?: string;
  onSelectVariant: (variant: AssetVariant) => void;
  onRetryDetails: () => void;
  onOpenPreview: (item: CatalogItem) => void;
  onClosePreview: () => void;
  onDismiss: () => void;
  onFavorite: (item: CatalogItem) => void;
  tools: ReactNode;
  onRename: (original: CatalogItem, nextName: string) => void;
}

const SPRING_BOUNCY = {
  type: "spring" as const,
  stiffness: 500,
  damping: 24,
  mass: 0.7,
};

function formatDate(iso: string) {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function shortLicense(raw: string) {
  const cleaned = raw.trim();
  if (!cleaned) return "—";
  const first = cleaned.split(/[。.,;\n]/)[0]?.trim() ?? cleaned;
  return first.length > 14 ? `${first.slice(0, 14)}…` : first;
}

export function buildAgentInstruction(
  item: CatalogItem,
  displayName: string,
  assetsRepository: string | null,
  variant?: AssetVariant,
) {
  const lines = [`素材：${displayName}`, `分类：${item.kind}`];
  if (item.technology.length > 0) {
    lines.push(`技术栈：${item.technology.join(", ")}`);
  }
  if (item.version) {
    if (assetsRepository) {
      lines.push(`仓库：${assetsRepository}`);
    }
    lines.push(`路径：${item.version.path}`);
    lines.push(`SHA：${item.version.commitSha}`);
    if (variant) {
      lines.push(`样式：${variant.label} (${variant.id})`);
      lines.push(`片段：${item.version.path}/src/variants/${variant.id}.html`);
    }
  }
  if (item.license) {
    lines.push(`授权：${shortLicense(item.license)}`);
  }
  if (item.originalUrl) {
    lines.push(`出处：${item.originalUrl}`);
  }
  if(item.notionUrl) lines.push(`Notion：${item.notionUrl}`);
  return lines.join("\n");
}

export async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    const written = await navigator.clipboard.writeText(text).then(() => true, () => false);
    if (written) return;
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "true");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  try {
    if (!document.execCommand("copy")) throw new Error("clipboard unavailable");
  } finally {
    area.remove();
  }
}

export function PreviewFrame({
  url,
  title,
  className,
  interactive = true,
  onFade,
  onPresented,
}: { url: string; title: string; className?: string; interactive?: boolean; onFade?: (fade: Animation) => void; onPresented?: () => void }) {
  const [loaded, setLoaded] = useState(false);
  async function reveal(frame: HTMLIFrameElement) {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (!frame.isConnected) return;
    frame.dataset.loaded = "";
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const fade = frame.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: "ease-out" });
      onFade?.(fade);
      await fade.finished.catch(() => {});
    }
    if (!frame.isConnected) return;
    setLoaded(true);
    onPresented?.();
  }
  return (
    <iframe
      className={className}
      onLoad={event => void reveal(event.currentTarget)}
      inert={!interactive || !loaded}
      title={title}
      src={url}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      aria-hidden={interactive ? undefined : true}
      tabIndex={interactive ? undefined : -1}
    />
  );
}

export function CoverZoom({ children, disabled = false, zoomArt = children }: { children: ReactNode; disabled?: boolean; zoomArt?: ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  const view = useRef<HTMLDialogElement>(null);
  function zoom(open: boolean) {
    const dialog = view.current!;
    if (open) dialog.showModal();
    const image = dialog.firstElementChild!;
    const from = button.current!.getBoundingClientRect();
    const to = image.getBoundingClientRect();
    const small = {
      transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
      borderRadius: "13px",
    };
    const options = {
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : open ? 520 : 430,
      easing: "cubic-bezier(.22,1,.36,1)",
      direction: open ? "normal" as const : "reverse" as const,
    };
    dialog.animate([{ backgroundColor: "transparent" }, { backgroundColor: "var(--studio-ink)" }], options);
    const transition = image.animate([small, { transform: "none", borderRadius: "0px" }], options);
    if (!open) transition.onfinish = () => dialog.close();
  }
  return <>
    <button type="button" className="stage-idle" inert={disabled} aria-label="全屏看图" ref={button} onClick={() => zoom(true)}>
      {children}
    </button>
    <dialog className="cover-zoom" ref={view} aria-label="全屏看图"
      onCancel={event => { event.preventDefault(); event.stopPropagation(); zoom(false); }}
      onClick={event => { event.stopPropagation(); zoom(false); }}>
      <div className="cover-zoom-art">{zoomArt}</div>
    </dialog>
  </>;
}

export function PreviewWorkbench({
  item,
  displayName,
  assetsRepository,
  itemIndex,
  canPreview,
  preview,
  onPresented,
  variants,
  selectedVariant,
  detailsError,
  onSelectVariant,
  onRetryDetails,
  onOpenPreview,
  onClosePreview,
  onRename,
  onDismiss,
  onFavorite,
  tools,
}: PreviewWorkbenchProps) {
  const [settled, setSettled] = useState(item);
  const [incoming, setIncoming] = useState<Animation>();
  const [dominant, setDominant] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const subtitle = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (preview?.presented) setSettled(item);
  }, [item, preview?.presented]);

  useLayoutEffect(() => {
    setDominant(false);
    const node = (incoming?.effect as KeyframeEffect | null)?.target;
    if (!incoming || !node?.isConnected || settled?.id === item?.id) return;
    const labels = [title.current, subtitle.current];
    let raf = 0;
    let next = false;
    function follow() {
      const p = incoming?.effect?.getComputedTiming().progress ?? 1;
      if (!node?.isConnected || p >= 1) return;
      for (const el of labels) if (el) el.style.opacity = String(Math.abs(1 - 2 * p));
      if (!next && p >= .5) {
        next = true;
        flushSync(() => setDominant(true));
      }
      raf = requestAnimationFrame(follow);
    }
    raf = requestAnimationFrame(follow);
    return () => {
      cancelAnimationFrame(raf);
      for (const el of labels) el?.style.removeProperty("opacity");
    };
  }, [incoming, item?.id, settled?.id, preview?.kind]);

  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  const [replayKey, setReplayKey] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [tab, setTab] = useState<DetailTab>("prompt");
  const tabsId = useId();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const promptCopied = copiedKey === "main-prompt";
  const copyRequest = useRef(0);
  const copyTimer = useRef<number>(undefined);
  const [snippetAttempt, setSnippetAttempt] = useState(0);
  const [snippet, setSnippet] = useState<{
    identity: string;
    result: { text: string } | { error: string };
  } | null>(null);
  const [editingTitle, setEditingTitle] = useState<CatalogItem | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);

  const previewMatchesItem = Boolean(item && preview && matchesAsset(item, preview.intent.asset));
  const showingFullscreen = fullscreen && previewMatchesItem && (preview?.kind === "ready" || !!preview?.previous);
  const itemId = item?.id;
  const versionKey = canPreview ? item?.versionKey : null;
  const variantId = selectedVariant?.id;
  const variantTimer = useRef<number>(undefined);
  const cancelVariantHover = () => window.clearTimeout(variantTimer.current);

  useEffect(() => {
    window.addEventListener("blur", cancelVariantHover);
    return () => {
      window.removeEventListener("blur", cancelVariantHover);
      cancelVariantHover();
    };
  }, [itemId, versionKey, variantId]);

  const snippetIdentity = itemId && versionKey && variantId
    ? JSON.stringify([itemId, versionKey, variantId]) : null;
  const currentSnippet = snippetIdentity && snippet?.identity === snippetIdentity
    ? snippet.result : null;

  useEffect(() => {
    if (!itemId || !versionKey || !variantId || !snippetIdentity) return;
    let active = true;
    void readVariantSnippet({ id: itemId, versionKey }, variantId).then(
      (text) => {
        if (active) setSnippet({ identity: snippetIdentity, result: { text } });
      },
      (error: unknown) => {
        if (active) {
          reportFailure("读取失败", assetErrorMessage(error));
          setSnippet({ identity: snippetIdentity, result: { error: assetErrorMessage(error) } });
        }
      },
    );
    return () => { active = false; };
  }, [itemId, versionKey, variantId, snippetIdentity, snippetAttempt]);

  useEffect(() => {
    setFullscreen(false);
    setViewport("desktop");
    setEditingTitle(null);
  }, [item?.id]);

  useEffect(() => {
    setCopiedKey(null);
    return () => {
      copyRequest.current++;
      window.clearTimeout(copyTimer.current);
    };
  }, [itemId, versionKey, variantId]);

  useEffect(() => {
    if (!editingTitle) return;
    const input = titleInputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [editingTitle]);

  useEffect(() => {
    if (!fullscreen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setFullscreen(false); }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fullscreen]);

  const instruction = useMemo(
    () => (item ? buildAgentInstruction(item, displayName, assetsRepository, selectedVariant) : ""),
    [item, displayName, assetsRepository, selectedVariant],
  );
  const handleCopy = (key: string, text: string) => {
    const request = ++copyRequest.current;
    window.clearTimeout(copyTimer.current);
    setCopiedKey(null);
    void copyText(text).then(() => {
      if (copyRequest.current !== request) return;
      setCopiedKey(key);
      copyTimer.current = window.setTimeout(() => setCopiedKey(null), 1800);
    }).catch(() => {
      if (copyRequest.current === request) reportFailure("复制失败");
    });
  };

  const beginEditTitle = () => {
    if (!item) return;
    setDraftTitle(displayName);
    setEditingTitle(item);
  };

  const commitTitle = () => {
    if (!editingTitle) return;
    const trimmed = draftTitle.trim();
    if (trimmed && trimmed !== displayName) onRename(editingTitle, trimmed);
    setEditingTitle(null);
  };

  if (!item) {
    return (
      <aside className="workbench workbench-empty" aria-label="预览">
        <GlyphBackground
          className="workbench-empty-canvas"
          glowColor="#54504a"
          shapeColor="#b85648"
          fontSize={10}
          rest={0.022}
          haze={0.16}
          hoverInk={0.38}
        />
      </aside>
    );
  }

  const viewportOptions: { id: ViewportMode; label: string; Icon: typeof Monitor }[] = [
    { id: "desktop", label: "桌面", Icon: Monitor },
    { id: "tablet", label: "平板", Icon: Tablet },
    { id: "mobile", label: "移动", Icon: Smartphone },
  ];

  const switching = previewMatchesItem && isPreviewSwitching(preview);
  const stageControls = previewMatchesItem && preview?.presented && (
    <div className="stage-toolbar">
      <div className="stage-viewport-group" role="group" aria-label="视口">
        {viewportOptions.map(({ id, label, Icon }) => {
          const active = viewport === id;
          return (
            <motion.button
              key={id}
              type="button"
              className={cn("stage-icon-btn", active && "is-active")}
              whileTap={{ scale: 0.9 }}
              transition={SPRING_BOUNCY}
              onClick={() => setViewport(id)}
              aria-label={label}
              title={label}
            >
              {active && (
                <motion.span
                  layoutId={fullscreen ? "fs-viewport-thumb" : "viewport-thumb"}
                  className="stage-icon-thumb"
                  transition={SPRING_BOUNCY}
                />
              )}
              <Icon size={14} strokeWidth={1.7} aria-hidden="true" />
            </motion.button>
          );
        })}
      </div>
      <div className="stage-action-group">
        <motion.button
          type="button"
          className="stage-icon-btn"
          whileHover={{ scale: 1.08 }}
          whileTap={{ scale: 0.88, rotate: -35 }}
          transition={SPRING_BOUNCY}
          onClick={() => setReplayKey((n) => n + 1)}
          aria-label="重置"
          title="重置"
        >
          <RotateCcw size={14} strokeWidth={1.7} aria-hidden="true" />
        </motion.button>
        <motion.button
          type="button"
          className="stage-icon-btn"
          whileHover={{ scale: 1.08 }}
          whileTap={{ scale: 0.9 }}
          transition={SPRING_BOUNCY}
          onClick={() => setFullscreen((open) => !open)}
          aria-label={fullscreen ? "退出全屏" : "全屏"}
          title={fullscreen ? "退出全屏" : "全屏"}
        >
          {fullscreen ? (
            <Minimize2 size={14} strokeWidth={1.7} aria-hidden="true" />
          ) : (
            <Maximize2 size={14} strokeWidth={1.7} aria-hidden="true" />
          )}
        </motion.button>
        <motion.button
          type="button"
          className="stage-icon-btn"
          whileHover={{ scale: 1.08 }}
          whileTap={{ scale: 0.9 }}
          transition={SPRING_BOUNCY}
          onClick={() => {
            setFullscreen(false);
            onClosePreview();
          }}
          aria-label="停止预览"
          title="停止预览"
        >
          <X size={14} strokeWidth={1.7} aria-hidden="true" />
        </motion.button>
      </div>
    </div>
  );

  const pendingTitle = settled && settled.id !== item.id;
  const caption = pendingTitle && !dominant ? settled : item;
  const captionName = caption.id === item.id ? displayName : caption.name;
  const coverProps = { item, displayName, index: itemIndex, large: true, canLoad: canPreview };
  const renderFrame = () => {
    const target = previewMatchesItem ? preview : null;
    const incoming = target?.kind === "ready" ? target.ticket : undefined;
    return (
      <div className={cn("stage-iframe-shell", `viewport-${viewport}`)} aria-busy={switching}>
        {!target?.previous && !target?.presented && <CoverZoom disabled={!!target} zoomArt={<AssetCover {...coverProps} />}>
          <AssetCover {...coverProps} onPresented={() => setSettled(item)} onFade={setIncoming} />
        </CoverZoom>}
        {[target?.previous, incoming].map(ticket => ticket && (
          <PreviewFrame
            key={`${ticket.session}-${replayKey}`}
            title={ticket === incoming ? displayName : "上一个预览"}
            url={ticket.url}
            interactive={ticket === incoming}
            onFade={setIncoming}
            onPresented={() => onPresented(ticket)}
          />
        ))}
        {target?.kind === "failed" && (
          <div className="stage-message is-error">
            <button type="button" className="studio-btn-ghost" onClick={() => onOpenPreview(item)}>重试</button>
          </div>
        )}
      </div>
    );
  };

  return (
    <>
      <aside className="workbench" aria-label="素材预览">
        <div className="workbench-title-row">
          {editingTitle ? (
            <div className="workbench-title-editor">
              <input
                ref={titleInputRef}
                type="text"
                value={draftTitle}
                maxLength={120}
                aria-label="编辑素材名称"
                onChange={(event) => setDraftTitle(event.target.value)}
                onBlur={commitTitle}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitTitle();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    setEditingTitle(null);
                  }
                }}
              />
              <button
                type="button"
                className="title-edit-action"
                aria-label="保存名称"
                onMouseDown={(event) => event.preventDefault()}
                onClick={commitTitle}
              >
                <Check size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <>
              <h2
                ref={title}
                className="workbench-title-text"
                tabIndex={-1}
                onDoubleClick={pendingTitle ? undefined : beginEditTitle}
              >
                {captionName}
              </h2>
              <div className="workbench-title-tools">
                <motion.button
                  type="button"
                  className="workbench-edit-btn"
                  whileHover={{ scale: 1.1 }}
                  whileTap={{ scale: 0.9 }}
                  transition={SPRING_BOUNCY}
                  disabled={!!pendingTitle}
                  onClick={beginEditTitle}
                  aria-label="重命名素材"
                  title="重命名"
                >
                  <Pencil size={13} strokeWidth={1.7} aria-hidden="true" />
                </motion.button>
                {caption.revision && <button type="button" disabled={!!pendingTitle} aria-label={caption.favorite ? "取消收藏" : "收藏"}
                  className="workbench-edit-btn" aria-pressed={caption.favorite} onClick={() => onFavorite(item)}>
                  <Bookmark size={16} fill={caption.favorite ? "currentColor" : "none"}/>
                </button>}
                <button type="button" className="workbench-edit-btn" aria-label="关闭详情" onClick={onDismiss}>
                  <X size={17}/>
                </button>
              </div>
            </>
          )}
        </div>

        <div className="workbench-subtitle" ref={subtitle}>
          {[caption.kind, ...caption.technology.slice(0, 2), caption.license && shortLicense(caption.license)].filter(Boolean).join("  ·  ")}
        </div>
        <div className="workbench-stage-wrap">
          <div
            className={cn("workbench-stage", showingFullscreen && "fullscreen-overlay")}
            role={showingFullscreen ? "dialog" : undefined}
            aria-modal={showingFullscreen || undefined}
            aria-label={showingFullscreen ? `${captionName} 全屏` : undefined}
          >
            <div className={showingFullscreen ? "fullscreen-bar" : "workbench-stage-bar"}>
              {showingFullscreen && <span className="fullscreen-title">{captionName}</span>}
              {stageControls}
            </div>
            <div className={showingFullscreen ? "fullscreen-stage" : "workbench-frame-wrap"}>
              {renderFrame()}
            </div>
          </div>
        </div>

        <div className="workbench-body">
          {variants.length > 0 && (
            <section className="workbench-variants" aria-label="集合样式">
              <div className="workbench-variant-heading">
                <strong>集合样式</strong>
                <span>{variants.length} 款</span>
              </div>
              <div className="workbench-variant-options" role="group" aria-label="选择样式">
                {variants.map((variant) => (
                  <button
                    type="button"
                    className="workbench-variant-option"
                    key={variant.id}
                    aria-pressed={variant.id === variantId}
                    onPointerEnter={(event) => {
                      cancelVariantHover();
                      if (event.pointerType !== "mouse" || event.buttons || variant.id === variantId) return;
                      const button = event.currentTarget;
                      variantTimer.current = window.setTimeout(() => {
                        if (button.matches(":hover") && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
                          onSelectVariant(variant);
                        }
                      }, 280);
                    }}
                    onPointerLeave={cancelVariantHover}
                    onPointerCancel={cancelVariantHover}
                    onClick={() => {
                      cancelVariantHover();
                      onSelectVariant(variant);
                    }}
                  >
                    {variant.label}
                  </button>
                ))}
              </div>
              {selectedVariant && (
                <div className="workbench-variant-copy">
                  {selectedVariant.description && <p>{selectedVariant.description}</p>}
                  {currentSnippet && "error" in currentSnippet ? (
                    <button type="button" className="studio-btn-ghost" onClick={() => {
                      setSnippet(null);
                      setSnippetAttempt((value) => value + 1);
                    }}>
                      重试
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="studio-btn-outline"
                      disabled={!currentSnippet || switching}
                      onClick={() => {
                        if (currentSnippet && snippetIdentity) {
                          handleCopy(snippetIdentity, currentSnippet.text);
                        }
                      }}
                    >
                      <Copy size={13} aria-hidden="true" />
                      {currentSnippet && copiedKey === snippetIdentity ? "已复制" : "复制此样式"}
                    </button>
                  )}
                </div>
              )}
            </section>
          )}
          {detailsError && (
            <button type="button" className="studio-btn-ghost" onClick={onRetryDetails}>
              重试
            </button>
          )}
          <div className="workbench-head">
            <div className="workbench-head-actions">
              <div className="detail-actions">{tools}</div>
              {canPreview && (
                <motion.button
                  type="button"
                  className="studio-btn-outline"
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.96 }}
                  transition={SPRING_BOUNCY}
                  onClick={previewMatchesItem ? onClosePreview : () => onOpenPreview(item)}
                >
                  {previewMatchesItem
                    ? <Square size={11} strokeWidth={1.9} aria-hidden="true" />
                    : <Play size={12} strokeWidth={1.9} aria-hidden="true" />}
                  <span>{previewMatchesItem ? "停止" : "试用"}</span>
                </motion.button>
              )}
              <motion.button
                type="button"
                className="studio-btn-primary"
                whileHover={{ scale: 1.015 }}
                whileTap={{ scale: 0.97 }}
                transition={SPRING_BOUNCY}
                disabled={switching}
                onClick={() => handleCopy("main-prompt", instruction)}
              >
                <AnimatePresence mode="wait" initial={false}>
                  <motion.span
                    key={promptCopied ? "copied" : "copy"}
                    className="btn-inline-content"
                    initial={{ opacity: 0, scale: 0.85 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.85 }}
                    transition={SPRING_BOUNCY}
                  >
                    {promptCopied
                      ? <Check size={14} strokeWidth={2} aria-hidden="true" />
                      : <Copy size={13} strokeWidth={1.8} aria-hidden="true" />}
                    <span>{promptCopied ? "已复制" : "复制指令"}</span>
                  </motion.span>
                </AnimatePresence>
              </motion.button>
            </div>
          </div>

          <div className="workbench-tabs" role="tablist" aria-label="详情" onKeyDown={event => {
            if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing) return;
            const current = detailTabs.findIndex(entry => entry.id === tab);
            const count = detailTabs.length;
            let next: number;
            switch (event.key) {
              case "ArrowRight": next = (current + 1) % count; break;
              case "ArrowLeft": next = (current + count - 1) % count; break;
              case "Home": next = 0; break;
              case "End": next = count - 1; break;
              default: return;
            }
            event.preventDefault();
            setTab(detailTabs[next].id);
            event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
          }}>
            {detailTabs.map((entry) => {
              const active = tab === entry.id;
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  id={tabsId + "-" + entry.id}
                  aria-controls={tabsId + "-panel"}
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  className={cn("workbench-tab", active && "is-active")}
                  onClick={() => setTab(entry.id)}
                >
                  <span>{entry.label}</span>
                  {active && (
                    <motion.span
                      layoutId="workbench-tab-line"
                      className="workbench-tab-line"
                      transition={SPRING_BOUNCY}
                    />
                  )}
                </button>
              );
            })}
          </div>

          <div className="workbench-tab-panel" role="tabpanel" id={tabsId + "-panel"} aria-labelledby={tabsId + "-" + tab}>
            {tab === "prompt" && (
              <div className="detail-instruction">{instruction}</div>
            )}

            {tab === "files" && (
              <div className="detail-list">
                <div className="detail-row">
                  <span>路径</span>
                  <code>{item.version?.path ?? "—"}</code>
                </div>
                <div className="detail-row">
                  <span>SHA</span>
                  <code>
                    {item.version ? item.version.commitSha.slice(0, 12) : "—"}
                  </code>
                </div>
                <div className="detail-row">
                  <span>技术栈</span>
                  <span>
                    {item.technology.length > 0
                      ? item.technology.join(" · ")
                      : "—"}
                  </span>
                </div>
              </div>
            )}

            {tab === "source" && (
              <div className="detail-list">
                <dl className="workbench-specs">
                  <div>
                    <dt>类型</dt>
                    <dd>{item.kind}</dd>
                  </div>
                  <div>
                    <dt>状态</dt>
                    <dd>{item.status}</dd>
                  </div>
                  <div>
                    <dt>授权</dt>
                    <dd title={item.license || undefined}>
                      {shortLicense(item.license)}
                    </dd>
                  </div>
                  <div>
                    <dt>更新</dt>
                    <dd>{formatDate(item.lastEdited)}</dd>
                  </div>
                </dl>

                {item.tags.length > 0 && (
                  <div className="workbench-chips">
                    {item.tags.map((tag) => (
                      <span key={`tag-${tag}`} className="studio-chip is-muted">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
                {item.rating !== null && (
                  <div className="detail-row">
                    <span>评分</span>
                    <span>{item.rating}</span>
                  </div>
                )}
                {item.review&&<div className="detail-row"><span>对照记录</span><span>{item.review.reference} {item.review.note|| (item.review.checked?"已确认":"待核验")}</span></div>}
                {[
                  { key: "notion-url", label: "Notion", url: item.notionUrl },
                  { key: "original-url", label: "出处", url: item.originalUrl },
                ].map(({ key, label, url }) => {
                  if (!url) return null;
                  const copied = copiedKey === key;
                  return (
                    <div key={key} className="detail-row">
                      <span>{label}</span>
                      <button type="button" className="detail-copy-link" onClick={() => handleCopy(key, url)}>
                        <span>{copied ? "已复制" : "复制"}</span>
                        {copied
                          ? <Check size={12} strokeWidth={2} aria-hidden="true" />
                          : <Copy size={12} strokeWidth={1.7} aria-hidden="true" />}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </aside>

    </>
  );
}
