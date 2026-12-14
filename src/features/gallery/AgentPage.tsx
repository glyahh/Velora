import { reportFailure } from "@/components/studio/FailureNotice";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import {
  Archive,
  ArrowUp,
  Camera,
  CodeXml,
  Copy,
  Contrast,
  FileCode2,
  Layers,
  Images,
  Palette,
  Plus,
  SlidersVertical,
  Link2,
  Paperclip,
  RotateCw,
  Square,
  X,
} from "lucide-react";
import { copyText } from "@/components/studio/PreviewWorkbench";
import { type CatalogItem, type SaveItem, readSetting, setting } from "./catalog";
import { type AssetVariant, readAssetDetails } from "./preview";
import { componentCode, freshItem, packHtml, type Files } from "./packages";
import { TasteInvite, TastePanel, useTaste } from "./taste/Taste";
import { AgentHorizon, entranceMs } from "./AgentHorizon";
import { DraftDeck, Attachments, cardName, collectReferences, type Card } from "./DraftDeck";
import type { DraftSlot } from "./catalog";
import { useComposerLayout, useFocusPreview, withPreviewExit } from "./FocusPreview";
import { Sheet } from "./LibraryTools";
import { AgentExchange, draftMetadata, receiveProgress, type AgentTurn, type GenerationEvent, type LiveTurn, type TurnResult } from "./AgentConversation";
import "./agent-workspace.css";
import { AgentEngine, defaultEngine, normalizeEngine, engineChoice, type EngineConfig, type EngineCatalog } from "./AgentEngine";
import { useAnnotations, annotationPrompt, captureArtwork, type Annotation } from "./AgentAnnotations";
import { type Reference, referenceFromFile, referenceFromUrl } from "./reference";
import { recentContext, runNative, type Generation } from "./nativeAgent";

const AgentHistory = lazy(() => import("./AgentHistory").then((module) => ({ default: module.AgentHistory })));

export interface AgentInput {
  item: CatalogItem;
  variant?: AssetVariant;
}
type Version = { html: string; brief: string; id: string; number: number; operation?: "generated" | "edited" };
type Ticket = { url: string; session: string };
type DraftPreview =
  | { version: Version; state: "failed" }
  | { version: Version; state: "loading" | "ready"; ticket: Ticket; files: Files };
const newSlot = (): DraftSlot => `draft:${crypto.randomUUID()}`;
export type Draft = {
  upload?: boolean;
  gallery?: { id: string; variant?: string; cover?: string };
  modified?: number;
  attachments?: DraftSlot[];
  name: string;
  versions: Version[];
  turns: AgentTurn[];
  annotations?: Record<string, Annotation[]>;
  reference?: Reference;
  original?: string;
  mode: "new" | "tweak";
  brief: string;
};
type Panel =
  | "tools"
  | "tone"
  | "reference"
  | "reset"
  | "url"
  | "snippet"
  | "library"
  | "source"
  | "publish"
  | "taste"
  | "examples"
  | "input"
  | "import"
  | "choose";
const blank = (): Draft => ({ name: "", mode: "new", versions: [], turns: [], brief: "" });
const sample =
  '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>body{margin:0;height:100vh;display:grid;place-items:center;background:#f7f6f2}button{background:#b35345;border:0;border-radius:10px;padding:16px 34px;color:white;font:600 16px system-ui;cursor:pointer;transition:transform .22s}button:hover{transform:translateY(-4px)}</style></head><body><button>收藏</button></body></html>';
function unwrapDraft(text: string | null): Draft {
  if (!text) return blank();
  const obj = JSON.parse(text);
  if (
    !Array.isArray(obj?.versions) ||
    !obj.versions.every((v: Version) => typeof v.html === "string" && typeof v.id === "string")
  )
    throw new Error("草稿读取失败");
  const versions: Version[] = obj.versions.map((v: Version, i: number) => ({
    ...v, number: Number.isInteger(v.number) && v.number > 0 ? v.number : i + 1,
  }));
  const turns: AgentTurn[] = Array.isArray(obj.turns) ? obj.turns.map((turn: AgentTurn) =>
    turn.result.state === "running" ? { ...turn, result: { state: "interrupted" } } : turn)
    : versions.filter((v) => v.operation === "generated").map((v) => ({
      id: v.id, brief: v.brief, activity: [],
      result: { state: "ready", versionId: v.id, number: v.number, summary: draftMetadata(v.html).summary },
    }));
  return { ...blank(), ...obj, versions, turns };
}

type Tone = [hue: number, saturation: number, brightness: number];
const neutralTone: Tone = [0, 100, 100];
const toneFields = [
  { label: "色相", min: -180, unit: "°" },
  { label: "饱和度", min: 20, unit: "%" },
  { label: "亮度", min: 20, unit: "%" },
];
const toneStyle =
  /<style\s+data-studio-adjust(?:=""|='')?\s*>\s*body\s*\{\s*filter\s*:\s*hue-rotate\((-?\d+)deg\)\s+saturate\((\d+)%\)\s+brightness\((\d+)%\)\s*;?\s*\}\s*<\/style>/gi;

function splitTone(html: string) {
  let applied = neutralTone;
  const source = html.replace(toneStyle, (style, hue, saturation, brightness) => {
    const values: Tone = [Number(hue), Number(saturation), Number(brightness)];
    if (values.some((value, i) => value < toneFields[i].min || value > 180)) return style;
    applied = values;
    return "";
  });
  return { source, applied };
}

function adjust(source: string, [hue, saturation, brightness]: Tone) {
  const style = `<style data-studio-adjust>body{filter:hue-rotate(${hue}deg) saturate(${saturation}%) brightness(${brightness}%)}</style>`;
  return /<\/head>/i.test(source)
    ? source.replace(/<\/head>/i, (end) => style + end)
    : source + style;
}

function ToneControls({
  html,
  disabled,
  onApply,
}: {
  html: string;
  disabled: boolean;
  onApply: (source: string, tone: Tone) => void;
}) {
  const { source, applied } = useMemo(() => splitTone(html), [html]);
  const [tone, setTone] = useState(applied);
  function apply() {
    if (tone.every((value, i) => value === neutralTone[i])) {
      if (source !== html) onApply(source, tone);
    } else if (tone.some((value, i) => value !== applied[i])) {
      onApply(adjust(source, tone), tone);
    }
  }
  return (
    <div className="sliders">
      {toneFields.map(({ label, min, unit }, i) => (
        <label key={label}>
          {label}
          <input
            type="range"
            min={min}
            max={180}
            value={tone[i]}
            onChange={(e) => {
              const next: Tone = [...tone];
              next[i] = e.target.valueAsNumber;
              setTone(next);
            }}
          />
          <output>
            {tone[i]}
            {unit}
          </output>
        </label>
      ))}
      <button className="studio-btn-outline" disabled={disabled} onClick={apply}>
        应用微调
      </button>
    </div>
  );
}

let pendingPreview = Promise.resolve();
let pendingSave = Promise.resolve();
function useDraftPreview(current: Version | undefined, quiet = false) {
  const [result, setResult] = useState<DraftPreview>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setResult(undefined);
    if (!current) return;
    const controller = new AbortController();
    const { signal } = controller;
    let active: Ticket | undefined;
    const release = (ticket: Ticket) =>
      invoke("close_preview", { session: ticket.session }).catch(() => undefined);
    pendingPreview = pendingPreview.then(async () => {
      if (signal.aborted) return;
      try {
        const files = await packHtml(current.html);
        if (signal.aborted) return;
        const display = quiet ? files : await packHtml(withPreviewExit(current.html));
        if (signal.aborted) return;
        const ticket = await invoke<Ticket>("preview_draft", { files: display });
        if (signal.aborted) {
          await release(ticket);
          return;
        }
        active = ticket;
        setResult({ version: current, state: "loading", ticket, files });
      } catch (e) {
        if (!signal.aborted) {
          setResult({ version: current, state: "failed" });
          if (!quiet) reportFailure("预览失败", e, signal);
        }
      }
    });
    return () => {
      controller.abort();
      if (active) void release(active);
    };
  }, [current, attempt, quiet]);
  const preview = result?.version === current ? result : undefined;
  function loaded() {
    setResult(previous => previous === preview && previous?.state === "loading"
      ? { ...previous, state: "ready" } : previous);
  }
  function retry() {
    if (preview?.state === "failed") setAttempt(count => count + 1);
  }
  return { preview, loaded, retry };
}

function DraftCover({ version }: { version: Version }) {
  const { preview } = useDraftPreview(version, true);
  return preview && preview.state !== "failed" ?
    <iframe title="草稿缩略图" inert sandbox="allow-scripts" referrerPolicy="no-referrer" src={preview.ticket.url} /> :
    <FileCode2 size={20}/>;
}

export function AgentPage({
  items,
  input,
  save,
  added,
  titlebar,
  beforeLeave,
}: {
  beforeLeave: React.RefObject<(() => Promise<boolean>) | null>;
  items: CatalogItem[];
  input?: AgentInput;
  save: SaveItem;
  added: (id: string) => void;
  titlebar: (tools: ReactNode, workName: string, home?: () => void, previewControl?: ReactNode) => ReactNode;
}) {
  const [draft, setDraft] = useState<Draft>(blank);
  const [cards, setCards] = useState<Card[]>([]);
  const [slot, setSlot] = useState<DraftSlot>("draft");
  const replacement = useRef<Card | undefined>(undefined);
  const picks = draft.attachments ?? [];
  const chosen = picks.flatMap(key => cards.filter(card => card.key === key));
  const typing = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const unsaved = useRef<(() => Promise<void>) | null>(null);

  async function writeLatest() {
    clearTimeout(timer.current);
    const write = unsaved.current;
    if (!write) return true;
    try {
      await write();
      if (unsaved.current === write) unsaved.current = null;
      return !unsaved.current;
    } catch {
      // Each queued write reports its own error. Keep the edit available for retry.
      return false;
    }
  }
  async function flush() {
    clearTimeout(timer.current);
    await pendingSave;
    if (await writeLatest()) return true;
    reportFailure("保存失败", "草稿尚未保存，暂未离开");
    return false;
  }
  useLayoutEffect(() => {
    beforeLeave.current = flush;
    const closing = isTauri() ? getCurrentWindow().onCloseRequested(async event => {
      if (!await flush()) event.preventDefault();
    }) : undefined;
    return () => {
      beforeLeave.current = null;
      clearTimeout(timer.current);
      void closing?.then(stop => stop()).catch(report);
    };
  }, [beforeLeave]);
  const [ready, setReady] = useState(false);
  function toggle(key: DraftSlot) {
    patch({ attachments: picks.includes(key) ? picks.filter(id => id !== key) : [...picks, key] });
  }
  function persist(key: DraftSlot, next: Draft | null) {
    const value = next ? JSON.stringify({ ...next, modified: Date.now() }) : "";
    const task = pendingSave.then(async () => {
      if (new Blob([value]).size > 8 * 1024 * 1024) throw Error("草稿超过 8 MB，原稿已保留");
      await setting(key, value);
      setCards(previous => {
        const others = previous.filter(card => card.key !== key);
        return next ? [{ key, draft: next }, ...others] : others;
      });
    });
    pendingSave = task.catch(report);
    return task;
  }
  async function manage(card: Card, next: Draft | null) {
    setWorking(true);
    try {
      await persist(card.key, next);
      if (!next && picks.includes(card.key)) toggle(card.key);
    } catch {
      // The write queue reports the original failure.
    } finally {
      setWorking(false);
    }
  }
  function pickFile(target?: Card) {
    replacement.current = target;
    if (file.current) {
      file.current.multiple = empty && !target;
      file.current.click();
    }
  }
  async function addFiles(files: File[], target?: Card) {
    if (!files.length || controlsDisabled) return;
    if (!empty) {
      if (files.length > 1) return report("请在 Agent 首页添加多个附件");
      await attach(referenceFromFile(files[0]));
      return;
    }
    setWorking(true);
    try {
      for (const source of target ? files.slice(0, 1) : files) {
        const reference = await referenceFromFile(source);
        await persist(target?.key ?? newSlot(), {
          ...blank(), upload: true, name: target?.draft.name || source.name, reference,
        });
      }
    } catch (error) {
      report(error);
    } finally {
      setWorking(false);
    }
  }
  async function home() {
    if (busy || working || saving) return;
    setWorking(true);
    try {
      if (await flush()) reset({ ...blank(), brief: (await readSetting("composer")) ?? "" }, false);
    } catch (error) { report(error); }
    finally { setWorking(false); }
  }

  const [config, setConfig] = useState<EngineConfig>(defaultEngine);
  const [catalog, setCatalog] = useState<EngineCatalog>({});
  function changeEngine(next: EngineConfig) {
    setConfig(next);
    pendingSave = pendingSave
      .then(() => setting("agent", JSON.stringify(next)))
      .catch((error) => reportFailure("保存失败", error));
  }
  const taste = useTaste();
  const [examples, setExamples] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [changed, setChanged] = useState(false);
  const [remember, setRemember] = useState(false);
  const [includeFrame, setIncludeFrame] = useState(false);
  const [panel, setPanel] = useState<Panel>();
  const [index, setIndex] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [live, setLive] = useState<LiveTurn>();
  const [point, setPoint] = useState(0);
  const [captured, setCaptured] = useState<{ id: string; image: string }>();
  const [status, setStatus] = useState("");
  const [review, setReview] = useState("");
  const busy = Boolean(live);
  const composer = useRef<HTMLFormElement>(null);
  const [launch, setLaunch] = useState<{ id: string; rect: DOMRect }>();
  const empty = !draft.versions.length && !draft.turns.length && !draft.reference;
  const entering = !!launch && live?.id === launch.id && !live.stopping;

  useLayoutEffect(() => {
    if (!launch || !entering || !composer.current) return;
    const form = composer.current;
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const finish = () => setLaunch(undefined);
    const end = form.getBoundingClientRect();
    const start = launch.rect;
    const dx = start.left + start.width / 2 - end.left - end.width / 2;
    const dy = start.top + start.height / 2 - end.top - end.height / 2;
    const frames = Array.from({ length: 40 }, (_, i) => {
      const t = i / 39;
      const ease = (v: number) => v * v * (3 - 2 * v);
      const slide = ease(Math.min(1, t * 1.2));
      const widen = ease(Math.max(0, (t - .425) / .575));
      return {
        width: start.width + (end.width - start.width) * widen + "px",
        transform: `translate(${dx * (1-widen)}px, ${dy * (1-slide)}px)`,
      };
    });
    const animation = form.animate(frames, { duration: entranceMs * .6 });
    const timeout = window.setTimeout(finish, entranceMs);
    media.addEventListener("change", finish);
    window.addEventListener("resize", finish);
    return () => {
      animation.cancel();
      window.clearTimeout(timeout);
      window.removeEventListener("resize", finish);
      media.removeEventListener("change", finish);
    };
  }, [launch, entering]);
  const [saving, setSaving] = useState(false);
  const [working, setWorking] = useState(false);
  const [showRef, setShowRef] = useState(false);
  const [html, setHtml] = useState("");
  const [selected, setSelected] = useState<CatalogItem>();
  const [variants, setVariants] = useState<AssetVariant[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const conversation = useRef<HTMLElement>(null);
  const followConversation = useRef(true);
  const conversationOffset = useRef(0);
  const composing = useRef(false);
  const historyHandle = useRef<HTMLButtonElement>(null);
  const job = useRef<LiveTurn | undefined>(undefined);
  const candidate = useRef<AbortController | undefined>(undefined);
  const selection = useRef(0);
  const active = draft.versions[index];
  const { preview, loaded: previewLoaded, retry: retryPreview } = useDraftPreview(active);
  const previewState = active ? preview?.state ?? "loading" : undefined;
  const canSave = previewState === "ready";
  const controlsDisabled = working || busy || !loaded || !ready || saving;
  const notes = active ? draft.annotations?.[active.id] ?? [] : [];
  const annotations = useAnnotations({
    notes,
    replace: next => patch({ annotations: { ...draft.annotations, [active.id]: next } }),
    ready: canSave,
    disabled: controlsDisabled,
    showArtwork: () => setShowRef(false),
  });
  const { control, focused } = useFocusPreview(stage, canSave && !busy && !showRef && !annotations.open && !panel);
  const expanded = useComposerLayout(composer, busy ? "" : draft.brief, !busy && chosen.length > 0);
  const [collect, setCollect] = useState(false);
  const collectFile = useRef<HTMLInputElement>(null);
  const reference = draft.reference;
  const image = reference?.frames[point];
  const extraFrame =
    includeFrame && captured && captured.id === active?.id ? captured.image : undefined;
  const modelFrames = [...(reference?.frames ?? []), ...(extraFrame ? [extraFrame] : [])];
  const report = (e: unknown) => reportFailure("操作失败", e);
  function patch(change: Partial<Draft>) {
    setChanged(true);
    setDraft((d) => ({ ...d, ...change }));
  }
  function reset(next: Draft, dirty = true, key: DraftSlot = newSlot()) {
    setSlot(key);
    setChanged(dirty);
    setStatus("");
    setIndex(Math.max(0, next.versions.length - 1));
    setHistoryOpen(false);
    followConversation.current = true;
    conversationOffset.current = 0;
    setShowRef(!next.versions.length && Boolean(next.reference?.frames.length));
    annotations.reset();
    setDraft(next);
    setPoint(0);
    setRemember(false);
    setCaptured(undefined);
    setReview("");
    setPanel(undefined);
  }
  function selectVersion(next: number) {
    if (next === index) return retryPreview();
    setStatus("");
    setIndex(next);
    setReview("");
    annotations.reset();
  }
  function append(source: string, brief: string, nextBrief = "", run?: LiveTurn, changeSummary?: string) {
    if (!run && source === active?.html) {
      retryPreview();
      setPanel(undefined);
      return;
    }
    const number = (draft.versions.at(-1)?.number ?? 0) + 1;
    const version: Version = { html: source, brief, id: crypto.randomUUID(), number, operation: run ? "generated" : "edited" };
    const { name, summary: metadata } = draftMetadata(source);
    const summary = changeSummary ?? metadata;
    annotations.reset();
    setShowRef(false);
    setIndex(Math.min(draft.versions.length, 9));
    setChanged(true);
    setDraft((previous) => ({
      ...previous, name: previous.name || name, brief: nextBrief, attachments: undefined,
      versions: [...previous.versions, version].slice(-10),
      annotations: Object.fromEntries(Object.entries(previous.annotations ?? {}).filter(([id]) =>
        (!run || id !== active?.id) && previous.versions.slice(-9).some(v => v.id === id)
      )),
      turns: run ? previous.turns.map((turn) => turn.id === run.id
        ? { ...turn, activity: run.activity, phase: run.phase, result: { state: "ready", versionId: version.id, number, summary } } : turn) : previous.turns,
    }));
    setStatus("");
    setReview("");
    setPanel((current) => current === "tone" ? current : undefined);
  }
  useLayoutEffect(() => {
    const node = conversation.current;
    if (node && !historyOpen) {
      node.scrollTop = followConversation.current ? node.scrollHeight : conversationOffset.current;
    }
  }, [draft.turns, live, historyOpen]);
  useLayoutEffect(() => {
    const node = conversation.current;
    if (!busy || historyOpen || !node?.lastElementChild) return;
    const observer = new ResizeObserver(() => {
      if (followConversation.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node.lastElementChild);
    return () => observer.disconnect();
  }, [busy, historyOpen]);
  useEffect(() => {
    if (focused || panel || !historyOpen && !annotations.open) return;
    function closeTransient(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (annotations.open) {
        annotations.escape();
      } else if (historyOpen) {
        setHistoryOpen(false);
        historyHandle.current?.focus({ preventScroll: true });
      }
    }
    window.addEventListener("keydown", closeTransient);
    return () => window.removeEventListener("keydown", closeTransient);
  }, [annotations, historyOpen, panel, focused]);
  const [filter, setFilter] = useState("");
  const editable = items.filter(item => item.revision && item.versionKey && !item.trashed);
  const matches = editable.filter(item => [item.name, ...item.tags].join(" ").toLowerCase().includes(filter.trim().toLowerCase()));
  function openGallery(mode: "import" | "choose") {
    setFilter("");
    setSelected(undefined);
    setPanel(mode);
  }
  async function choose(item: CatalogItem, variant?: AssetVariant) {
    const current = ++selection.current;
    setWorking(true);
    try {
      if (!item.versionKey) {
        if (!await flush() || current !== selection.current) return;
        reset({
          ...blank(),
          name: item.name,
          reference: {
            label: item.name,
            url: item.originalUrl || undefined,
            frames: item.cover ? [item.cover] : [],
            times: [0],
          },
        });
        return;
      }
      if (!variant) {
        const choices = await readAssetDetails({ id: item.id, versionKey: item.versionKey });
        if (selection.current !== current) return;
        if (choices.length) {
          setSelected(item);
          setVariants(choices);
          setPanel(panel === "import" ? "import" : "choose");
          return;
        }
      }
      const code = await componentCode(item, variant?.id);
      if (selection.current !== current) return;
      const label = item.name + (variant ? " · " + variant.label : "");
      if (panel === "import") {
        const existing = cards.find(({ draft }) => draft.gallery?.id === item.id &&
          draft.gallery.variant === variant?.id && draft.reference?.source === code);
        if (existing) {
          if (!picks.includes(existing.key)) toggle(existing.key);
          setPanel(undefined);
        } else {
          await storeReference({ label, source: code, frames: [], times: [] }, current,
            { id: item.id, variant: variant?.id, cover: item.cover || undefined });
        }
        return;
      }
      if (!await flush() || current !== selection.current) return;
      reset({
        ...blank(),
        mode: "tweak",
        brief: empty ? draft.brief : "",
        attachments: empty ? draft.attachments : undefined,
        name: label + " · 微调",
        original: code,
        versions: [{ id: crypto.randomUUID(), number: 1, brief: "原件", html: code }],
        reference: {
          label,
          frames: [],
          times: [],
          url: item.originalUrl || undefined,
        },
      });
    } catch (e) {
      report(e);
    } finally {
      if (current === selection.current) setWorking(false);
    }
  }
  useEffect(() => {
    let alive = true;
    void pendingSave
      .then(async () => {
        const [prefs, saved, keys, brief] = await Promise.all([
          readSetting("agent"), readSetting("examples"), readSetting("deck"), readSetting("composer"),
        ]);
        const ids: DraftSlot[] = JSON.parse(keys || "[]");
        const results = await Promise.allSettled((["draft", ...ids] as DraftSlot[]).map(async key => {
          if (key !== "draft" && !/^draft:[0-9a-f-]{36}$/.test(key)) throw Error("草稿编号无效");
          const draft = unwrapDraft(await readSetting(key));
          return { key, draft };
        }));
        if (!alive) return;
        if (prefs) setConfig(normalizeEngine(JSON.parse(prefs)));
        if (saved) setExamples(JSON.parse(saved));
        const loadedCards: Card[] = [];
        let available = false;
        let initialBrief = brief ?? "";
        for (const result of results) {
          if (result.status === "rejected") {
            reportFailure("读取失败", result.reason);
            continue;
          }
          const { key, draft } = result.value;
          if (key === "draft" && !draft.versions.length && !draft.turns.length && !draft.reference) {
            available = true;
            initialBrief = brief ?? draft.brief;
          } else loadedCards.push(result.value);
        }
        setCards(loadedCards.sort((a,b) => (b.draft.modified ?? 0) - (a.draft.modified ?? 0)));
        reset({ ...blank(), brief: initialBrief }, false, available ? "draft" : newSlot());
        setReady(true);
        if (input) void choose(input.item, input.variant);
      })
      .catch(report)
      .finally(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
      selection.current++;
      candidate.current?.abort();
      if (job.current) {
        const { id } = job.current;
        job.current = undefined;
        void invoke("cancel_generation", { id }).catch(() => undefined);
      }
    };
  }, []);
  useLayoutEffect(() => {
    if (!loaded || !changed) return;
    unsaved.current = empty ? () => {
      const task = pendingSave.then(() => setting("composer", draft.brief));
      pendingSave = task.catch(report);
      return task;
    } : () => persist(slot, draft);
    clearTimeout(timer.current);
    if (typing.current) timer.current = window.setTimeout(writeLatest, 250);
    else void writeLatest();
    typing.current = false;
  }, [draft, loaded, changed, slot, empty]);
  useEffect(() => {
    let active = true;
    const subscription = listen<GenerationEvent>(
      "studio-generation",
      ({ payload }) => {
        const run = job.current;
        if (active && run && payload.id === run.id) {
          const next = receiveProgress(run, payload);
          if (next === run) return;
          job.current = next;
          setLive(next);
        }
      },
    );
    return () => {
      active = false;
      void subscription.then((fn) => fn()).catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    if (
      !active ||
      !canSave ||
      active.html !== draft.original ||
      !reference ||
      reference.frames.length
    )
      return;
    const frame = stage.current?.querySelector("iframe");
    if (!frame) return;
    let canceled = false;
    const delay = setTimeout(() => {
      void captureArtwork(frame)
        .then((result) => {
          if (!canceled) patch({ reference: { ...reference, frames: [result], times: [0] } });
        })
        .catch(() => {
          if (!canceled) reportFailure("预览失败", "原件画面未捕获，可手动取帧");
        });
    }, 260);
    return () => {
      canceled = true;
      clearTimeout(delay);
    };
  }, [canSave, active, draft.original, reference]);
  async function storeReference(ref: Reference, token: number, gallery?: Draft["gallery"]) {
    if (selection.current !== token) return;
    const key = newSlot();
    await persist(key, { ...blank(), upload: true, name: ref.label, reference: ref, gallery });
    if (selection.current !== token) return;
    toggle(key);
    setPanel(undefined);
  }
  async function addReference(load: Promise<Reference>) {
    const token = ++selection.current;
    setWorking(true);
    try {
      await storeReference(await load, token);
    } catch (e) { report(e); }
    finally { if (selection.current === token) setWorking(false); }
  }
  async function attach(load: Promise<Reference>) {
    const token = ++selection.current;
    setWorking(true);
    try {
      const ref = await load;
      if (selection.current === token) {
        setPoint(0);
        setReview("");
        annotations.reset();
        setShowRef(true);
        setPanel(undefined);
        patch({ reference: ref, name: draft.name || ref.label });
      }
    } catch (e) {
      report(e);
    } finally {
      if (token === selection.current) setWorking(false);
    }
  }
  async function capture() {
    const frame = stage.current?.querySelector("iframe");
    if (!frame || !active) return;
    try {
      const result = await captureArtwork(frame);
      setCaptured({ id: active.id, image: result });
      setIncludeFrame(false);
      setStatus("已保存当前帧");
    } catch (e) {
      report(e);
    }
  }
  function stop() {
    const run = job.current;
    if (!run || run.stopping) return;
    job.current = { ...run, stopping: true, answer: undefined };
    candidate.current?.abort();
    setLive(job.current);
    void invoke("cancel_generation", { id: run.id }).catch(error => {
      if (job.current?.id === run.id) report(error);
    });
  }
  async function generate() {
    if (job.current || working || !ready) return;
    if (picks.length !== chosen.length) return report("引用已失效，请重新选择");
    let refs;
    try {
      refs = collectReferences(chosen);
      if (refs.images.length + modelFrames.length > 10) throw Error("最多发送 10 帧，请减少附件");
    } catch (error) { report(error); return; }
    const { label, ...engine } = engineChoice(config, catalog);
    const native = engine.provider === "native" ? config.native : undefined;
    if (engine.provider === "native" && !native) return report("请先设置 Studio Agent");
    setPanel(undefined);
    const id = crypto.randomUUID();
    const run: LiveTurn = { id, activity: [], packing: false, phase: "read" };
    if (empty && composer.current && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setLaunch({ id, rect: composer.current.getBoundingClientRect() });
    }
    clearTimeout(timer.current);
    if (empty) pendingSave = pendingSave.then(() => setting("composer", "")).catch(report);
    job.current = run;
    followConversation.current = true;
    setHistoryOpen(false);
    setLive(run);
    setStatus("");
    annotations.reset();
    const turn: AgentTurn = {
      id,
      brief: draft.brief.trim() ? draft.brief : `${notes.length} 处标注`,
      input: {
        version: active?.number,
        frames: modelFrames.length + refs.images.length,
        annotated: notes.length > 0,
        annotations: notes.length ? notes : undefined,
        provider: label,
        nativeScope: native?.scope,
      },
      activity: [],
      result: { state: "running" },
    };
    setChanged(true);
    setDraft((previous) => ({ ...previous, turns: [...previous.turns, turn] }));
    const controller = new AbortController();
    if (native) candidate.current = controller;
    const timeout = native ? setTimeout(() => {
      if (job.current?.id !== id) return;
      controller.abort(new Error("本轮已超时，原稿已保留"));
      void invoke("cancel_generation", { id }).catch(report);
    }, 300000) : undefined;
    try {
      const request = {
        id,
        ...engine,
        brief:
          draft.brief +
          annotationPrompt(notes) + refs.brief +
          (extraFrame ? "\n最后一帧是当前草稿实拍，请定位与原参考的差异。" : "") +
          (reference?.frames.length
            ? "\n参考帧时间（毫秒）" +
              reference.times.join(",") +
              "，当前选中 " +
              reference.times[point]
            : ""),
        source: active?.html ?? "",
        referenceSource: [reference?.source === active?.html ? undefined : reference?.source, refs.source].filter(Boolean).join("\n\n") || undefined,
        images: [...refs.images, ...modelFrames],
        examples: native?.preferences && taste.hint ? [...examples, taste.hint].join("\n") : examples.join("\n"),
      };
      const output = native
        ? await runNative(request, native, recentContext(draft.turns, native.scope, active?.number), controller.signal, nativePhase => {
            const current = job.current;
            if (!current || current.id !== id || current.stopping) return;
            job.current = { ...current, phase: "work", nativePhase, answer: undefined, receiving: false };
            setLive(job.current);
          })
        : await invoke<Generation>("generate_component", { request });
      if (job.current?.id !== id) return;
      if (job.current.stopping) throw new Error("已取消生成");
      if (typeof output === "string") append(output, turn.brief, "", job.current);
      else if ("html" in output) append(output.html, turn.brief, "", job.current, output.summary);
      else {
        const { activity } = job.current;
        setDraft(previous => {
          const remaining = { ...previous.annotations };
          if (active && !native) delete remaining[active.id];
          return { ...previous, annotations: remaining, brief: "", attachments: undefined,
            turns: previous.turns.map(entry => entry.id === id
              ? { ...entry, activity, phase: "work", result: { state: "answered", answer: output.answer } }
              : entry) };
        });
      }
    } catch (e) {
      if (job.current?.id === id) {
        const { activity, phase } = job.current;
        const stopped = job.current.stopping || (!controller.signal.aborted && String(e) === "已取消生成");
        const result: TurnResult = { state: stopped ? "stopped" : "failed" };
        setDraft((previous) => ({ ...previous, turns: previous.turns.map((entry) =>
          entry.id === id ? { ...entry, activity, phase, result } : entry) }));
        if (!stopped) report(controller.signal.reason ?? e);
      }
    } finally {
      clearTimeout(timeout);
      if (candidate.current === controller) candidate.current = undefined;
      if (job.current?.id === id) {
        job.current = undefined;
        setLaunch(undefined);
        setLive(undefined);
      }
    }
  }
  function submit() {
    if (job.current || working || saving || !loaded || panel || composing.current || annotations.editing) return;
    if (!draft.brief.trim() && !notes.length) {
      reportFailure("请输入制作要求");
      return;
    }
    void generate();
  }
  async function publish(name: string, checked: boolean) {
    if (saving || !active || preview?.state !== "ready") return;
    setSaving(true);
    try {
      const item = freshItem(name, "组件", reference?.url ?? null);
      item.status = checked ? "已验证" : "待核验";
      item.cover = captured?.id === active.id ? captured.image : null;
      item.review = {
        note: review,
        reference: reference?.label || "",
        at: reference?.times[point] ?? 0,
        checked,
      };
      if (!await flush()) return;
      await save(item, preview.files);
      if (remember && active.brief) {
        const turn = draft.turns.find(t => t.result.state === "ready" && t.result.versionId === active.id);
        const annotations = turn?.input?.annotations?.map(note => note.text.trim()) ?? [];
        const brief = active.brief === annotations.length + " 处标注" ? "" : active.brief;
        const preference = [brief, ...annotations].filter(Boolean).join("，");
        const next = [preference, ...examples.filter(x => x !== preference)].slice(0, 8);
        await setting("examples", JSON.stringify(next)).catch(() =>
          reportFailure("保存失败", "组件已保存，偏好保存失败"),
        );
      }
      added(item.id);
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  }
  return (
    <main className="studio-agent" data-focused={focused || undefined} data-art={!!active || undefined}
      data-noting={annotations.open || undefined} data-horizon={empty ? "idle" : entering ? "entering" : undefined}
      onDragOver={event => event.preventDefault()}
      onDrop={event => {
        event.preventDefault();
        if (!panel) void addFiles(Array.from(event.dataTransfer.files));
      }}>
      {(empty || entering) && <AgentHorizon entering={entering} />}
      {titlebar(
        <button type="button" className="agent-title" aria-label="工作区工具" title="工作区工具"
          aria-haspopup="dialog" disabled={controlsDisabled} onClick={() => setPanel("tools")}>
          Agent
        </button>,
        (draft.mode === "tweak" ? draft.name.replace(/ · 微调$/, "") : draft.name) || (active ? "草稿 v" + active.number : ""),
        !empty && loaded && !busy ? home : undefined,
        control,
      )}
      <div className="agent-columns" data-history={historyOpen} data-chat={draft.turns.length > 0}>
        <section
          ref={conversation}
          className="agent-conversation" inert={focused}
          onScroll={(event) => {
            if (historyOpen) return;
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
            followConversation.current = scrollHeight - scrollTop - clientHeight < 25;
            conversationOffset.current = scrollTop;
          }}
          aria-label="Agent 对话"
          hidden={historyOpen || !draft.turns.length}
        >
          {draft.turns.map((turn) => (
            <AgentExchange
              key={turn.id}
              turn={turn}
              live={live?.id === turn.id ? live : undefined}
              versions={draft.versions}
              activeId={active?.id}
              previewState={previewState}
              disabled={controlsDisabled}
              select={selectVersion}
            />
          ))}
        </section>
        <section
          className="agent-output"
          aria-label="作品画布"

        >
          <div className="agent-stage" ref={stage} aria-busy={previewState === "loading"}>
            {image && showRef && <img src={image} alt="参考帧" />}
            {preview?.state === "failed" ? (
              <button type="button" className="agent-preview-retry" aria-label="重试预览" title="重试预览"
                disabled={controlsDisabled} onClick={retryPreview}>
                <RotateCw size={24} aria-hidden="true" />
              </button>
            ) : preview ? (
              <iframe
                key={preview.ticket.session}
                title="草稿预览"
                src={preview.ticket.url}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                inert={!canSave}
                onLoad={previewLoaded}
              />
            ) : !active && !empty && (
              <button
                disabled={controlsDisabled}
                aria-label="选择参考"
                onClick={() => pickFile()}
              >
                <Paperclip size={34} />
              </button>
            )}
            {canSave && !showRef && !busy && annotations.overlay}
          </div>
          {showRef && reference && reference.frames.length > 0 && (
            <div className="agent-reference tool-row frame-points">
              {reference.times.map((t, i) => (
                <button key={i} aria-pressed={point === i} onClick={() => setPoint(i)}>{(t / 1000).toFixed(2)}s</button>
              ))}
              <button className="agent-icon" type="button" aria-label="收起参考" title="收起参考"
                onClick={() => setShowRef(false)}><X size={15} /></button>
            </div>
          )}
          {!busy && annotations.chips}
          <form ref={composer} inert={focused} data-expanded={expanded} className="composer agent-composer" onSubmit={(event) => {event.preventDefault();submit();}}>
            <input
              type="file"
              ref={file}
              multiple={empty}
              hidden
              accept="image/*,video/*,.html,.js,.tsx,.css,.txt"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                const target = replacement.current;
                replacement.current = undefined;
                void addFiles(files, target);
              }}
            />
            {!busy && chosen.length > 0 && <Attachments chosen={chosen} toggle={toggle} disabled={controlsDisabled}/>}
            <input type="file" hidden ref={collectFile} accept="image/*,video/*,.html,.js,.tsx,.css,.txt"
              onChange={event => {
                const source = event.target.files?.[0];
                event.target.value = "";
                if (source) void addReference(referenceFromFile(source));
              }}/>
            <div className="agent-collect" onBlur={e => {
              if (!e.currentTarget.contains(e.relatedTarget)) setCollect(false);
            }} onKeyDown={e => { if (e.key === "Escape") setCollect(false); }}>
              <button className="agent-icon" type="button" disabled={controlsDisabled} aria-label="添加参考" aria-expanded={collect}
                onClick={() => setCollect(!collect)}><Plus size={18}/></button>
              {collect && <div className="collect-menu" onClick={() => setCollect(false)}>
                <button type="button" onClick={() => setPanel("url")}><Link2/>网页或图片链接</button>
                <button type="button" onClick={() => collectFile.current?.click()}><Paperclip/>图片、视频或文件</button>
                <button type="button" onClick={() => setPanel("snippet")}><CodeXml/>文字与代码</button>
                <button type="button" onClick={() => openGallery("import")}><Images/>从画廊导入</button>
                {cards.some(c => c.key !== slot) && <button type="button" onClick={() => setPanel("library")}><Layers/>已有草稿</button>}
              </div>}
            </div>
            <textarea
              rows={1}
              aria-label="制作要求"
              placeholder="发送消息"
              disabled={controlsDisabled}
              value={busy ? "" : draft.brief}
              onChange={(event) => { typing.current = true; patch({ brief: event.target.value }); }}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || composing.current ||
                    event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
              onPaste={(event) => {
                if (event.clipboardData.files.length) {
                  event.preventDefault();
                  void addFiles(Array.from(event.clipboardData.files));
                }
              }}
            />
            {loaded && <AgentEngine config={config} onChange={changeEngine} disabled={controlsDisabled} probe={catalog} setProbe={setCatalog} />}
            <div className="agent-compose-actions">
              {!empty && annotations.button}
              {busy ? (
                <button key="stop" type="button" className="agent-icon" aria-label="停止生成" title="停止生成"
                  disabled={live?.stopping} onClick={stop}>
                  <Square size={17}/>
                </button>
              ) : (
                <button key="send" type="submit" className="agent-icon agent-submit" aria-label="生成草稿" title="生成草稿" disabled={controlsDisabled || annotations.editing || (!draft.brief.trim() && !notes.length)} data-studio-accent>
                  <ArrowUp size={17}/>
                </button>
              )}
            </div>
          </form>
          <span className="agent-sr" role="status">
            {working ? "正在读取参考" : status || (canSave && !busy ? "草稿 v" + active.number + " 可试用" : "")}
          </span>
        </section>
        {historyOpen && (
          <Suspense fallback={null}>
            <AgentHistory
              versions={draft.versions}
              index={index}
              disabled={controlsDisabled}
              select={selectVersion}
            />
          </Suspense>
        )}
        <button
          ref={historyHandle}
          type="button"
          className="agent-history-handle"
          aria-label={historyOpen ? "关闭历史版本" : "版本"}
          title={historyOpen ? "关闭历史版本" : "历史版本"}
          aria-expanded={historyOpen}
          aria-controls={historyOpen ? "agent-history" : undefined}
          disabled={!draft.versions.length}
          onClick={() => setHistoryOpen(!historyOpen)}
        ><i aria-hidden="true" /></button>
      </div>
      {empty && cards.length > 0 && <DraftDeck cards={cards} chosen={chosen} toggle={toggle} disabled={controlsDisabled}
        preview={entry => entry.versions.length ? <DraftCover version={entry.versions.at(-1)!}/> : null}
        resume={async card => {
          if (await flush()) reset({ ...card.draft, attachments: card.draft.attachments?.filter(id => cards.some(c => c.key === id)) }, false, card.key);
        }}
        rename={(card, name) => void manage(card, { ...card.draft, name })}
        remove={card => void manage(card, null)} replace={pickFile}/>}
      {taste.invite && !panel && !controlsDisabled && !historyOpen && !annotations.editing && !draft.brief && (
        <TasteInvite dismiss={taste.dismiss} open={() => { taste.dismiss(); setPanel("taste"); }} />
      )}
      {panel && (
        <Sheet key={panel}
          title={
            {
              tools: "工作区工具",
              tone: "色彩微调",
              reference: "参考资料",
              reset: "新建草稿",
              input: "编辑 HTML",
              url: "添加链接",
              snippet: "文字与代码",
              library: "已有草稿",
              source: "组件代码",
              choose: "选择组件",
              import: "从画廊导入",
              examples: "制作偏好",
              taste: "审美测试",
              publish: "确认入库",
            }[panel]
          }
          close={() => {
            if (!saving) {
              selection.current++;
              setWorking(false);
              setPanel(undefined);
            }
          }}
        >
          {panel === "tools" && (
            <div className="agent-tools">
              <button onClick={() => setPanel("reset")}><Plus />添加组件</button>
              <button onClick={() => openGallery("choose")}><Layers />微调组件</button>
              <button onClick={() => { setHtml(active?.html || reference?.source || ""); setPanel("input"); }}><FileCode2 />编辑 HTML</button>
              <button disabled={!active} onClick={() => setPanel("tone")}><Palette />色彩微调</button>
              <button disabled={!active} onClick={() => setPanel("source")}><CodeXml />查看代码</button>
              <button disabled={!canSave} onClick={() => { setPanel(undefined); void capture(); }}><Camera />当前帧作封面</button>
              <button onClick={() => { setPanel(undefined); pickFile(); }}><Paperclip />添加参考文件</button>
              <button onClick={() => setPanel("url")}><Link2 />参考链接</button>
              {(reference || (captured && captured.id === active?.id)) &&
                <button onClick={() => setPanel("reference")}><Layers />参考资料</button>}
              <button disabled={!taste.profile} onClick={() => { taste.dismiss(); setPanel("taste"); }}><Contrast />审美测试</button>
              <button onClick={() => setPanel("examples")}><SlidersVertical />制作偏好</button>
              <button disabled={!canSave} onClick={() => setPanel("publish")}><Archive />确认入库</button>
            </div>
          )}
          {panel === "tone" && active && (
            <ToneControls key={active.id} html={active.html} disabled={controlsDisabled}
              onApply={(source, tone) => append(source, "色相、饱和度与亮度 " + tone.join(" / "), draft.brief)} />
          )}
          {panel === "reference" && (
            <div className="settings-body">
              {reference && (
                <div className="tool-row">
                  <span>{reference.label}</span>
                  {image && <button aria-pressed={showRef} onClick={() => {
                    annotations.reset(); setShowRef(!showRef); setPanel(undefined);
                  }}>对照</button>}
                  <button aria-label="移除参考" onClick={() => {
                    patch({ reference: undefined }); setShowRef(false); setReview(""); setPanel(undefined);
                  }}><X size={16} /></button>
                </div>
              )}
              {captured && captured.id === active?.id && (
                <label className="check-label">
                  <input type="checkbox" checked={includeFrame} onChange={(event) => setIncludeFrame(event.target.checked)} />
                  下轮附上当前草稿画面
                </label>
              )}
            </div>
          )}
          {panel === "reset" && (
            <div className="settings-body">
              <p>当前草稿会保留。</p>
              <button className="studio-btn-primary" onClick={() => { setPanel(undefined); void home(); }}>
                新建草稿
              </button>
            </div>
          )}
          {panel === "library" && (
            <div className="settings-body">
              {cards.filter(c => c.key !== slot && (c.draft.versions.length || c.draft.reference?.source || c.draft.reference?.frames.length)).map(card =>
                <button key={card.key} className="studio-btn-outline" aria-pressed={picks.includes(card.key)}
                  onClick={() => toggle(card.key)}>{picks.includes(card.key) && "✓ "}{cardName(card.draft)}</button>)}
              <button className="studio-btn-primary" onClick={() => setPanel(undefined)}>完成</button>
            </div>
          )}
          {panel === "snippet" && <form onSubmit={e => {
            e.preventDefault();
            const source = String(new FormData(e.currentTarget).get("snippet"));
            if (source.trim()) void addReference(Promise.resolve({ source, frames: [], times: [], label: "文字与代码" }));
          }}>
            <textarea rows={6} required name="snippet" aria-label="参考内容" />
            <button className="studio-btn-primary" disabled={working}>添加</button>
          </form>}
          {panel === "url" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void addReference(referenceFromUrl(String(new FormData(e.currentTarget).get("url"))));
              }}
            >
              <input
                type="url"
                name="url"
                defaultValue={reference?.url}
                required
                placeholder="https://…"
                aria-label="参考链接"
              />
              <button className="studio-btn-primary" disabled={working}>
                读取参考
              </button>
            </form>
          )}
          {panel === "input" && (
            <div className="settings-body">
              <textarea
                aria-label="HTML 源码"
                value={html}
                rows={12}
                onChange={(e) => setHtml(e.target.value)}
              />
              <div className="tool-row">
                <button className="studio-btn-outline" onClick={() => setHtml(sample)}>
                  载入示例
                </button>
                <button
                  className="studio-btn-primary"
                  disabled={!html.trim()}
                  onClick={() => append(html, "手动编辑", draft.brief)}
                >
                  预览草稿
                </button>
              </div>
            </div>
          )}
          {panel === "source" && (
            <div className="settings-body">
              <button className="studio-btn-outline" type="button" aria-label="复制草稿" title="复制草稿" onClick={() => active && void copyText(active.html).then(() => setStatus("已复制")).catch(report)}><Copy size={17} /></button>
              <pre>{active?.html}</pre>
            </div>
          )}
          {(panel === "choose" || panel === "import") && (
            <div className="settings-body">
              {!selected && !!editable.length && <input type="search" aria-label="搜索画廊" placeholder="搜索画廊"
                value={filter} onChange={event => setFilter(event.target.value)} />}
              {selected && <button disabled={working} onClick={() => setSelected(undefined)}>返回画廊列表</button>}
              {selected
                ? variants.map((v) => (
                    <button
                      className="studio-btn-outline"
                      key={v.id}
                      onClick={() => void choose(selected, v)}
                    >
                      {v.label}
                    </button>
                  ))
                : matches
                    .map((item) => (
                      <button
                        key={item.id}
                        className="gallery-choice" disabled={working}
                        onClick={() => void choose(item)}
                      >
                        {item.cover ? <img src={item.cover} alt=""/> : <Images size={18}/>}
                        <span data-studio-content="user">{item.name}</span>
                      </button>
                    ))}
              {!selected && !matches.length && <p>{editable.length ? "没有匹配的组件" : "暂无可微调组件"}</p>}
            </div>
          )}
          {panel === "taste" && <TastePanel taste={taste} />}
          {panel === "examples" && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const entries = String(new FormData(e.currentTarget).get("preferences"))
                  .split("\n")
                  .filter(Boolean)
                  .slice(0, 8);
                try {
                  await setting("examples", JSON.stringify(entries));
                  setExamples(entries);
                  setPanel(undefined);
                } catch (e) {
                  report(e);
                }
              }}
            >
              <textarea
                name="preferences"
                aria-label="制作偏好"
                rows={6}
                maxLength={6000}
                defaultValue={examples.join("\n")}
              />
              <button className="studio-btn-primary">保存偏好</button>
            </form>
          )}
          {panel === "publish" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void publish(String(form.get("name")).trim(), form.has("checked"));
              }}
            >
              <label>
                组件名称
                <input name="name" required maxLength={120} defaultValue={draft.name || "新组件"} />
              </label>
              <label>
                对照记录
                <textarea value={review} onChange={(e) => setReview(e.target.value)} />
              </label>
              <label className="check-label">
                <input type="checkbox" name="checked" /> 已确认与参考一致，并验证复制结果
              </label>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={remember}
                  onChange={(e) => setRemember(e.target.checked)}
                />{" "}
                将本轮意见记为制作偏好
              </label>
              <button disabled={saving} className="studio-btn-primary">
                另存到组件库
              </button>
            </form>
          )}
        </Sheet>
      )}
    </main>
  );
}
