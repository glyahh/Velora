import { reportFailure } from "@/components/studio/FailureNotice";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Archive,
  ArrowUp,
  Camera,
  CodeXml,
  Copy,
  Crosshair,
  FileCode2,
  Layers,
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
import { Sheet } from "./LibraryTools";
import { AgentExchange, draftMetadata, receiveProgress, type AgentTurn, type GenerationEvent, type LiveTurn, type TurnResult } from "./AgentConversation";
import "./agent-workspace.css";
import { AgentEngine, defaultEngine, normalizeEngine, engineChoice, type EngineConfig, type EngineCatalog } from "./AgentEngine";
import { captureFrame, type Reference, referenceFromFile, referenceFromUrl } from "./reference";

const AgentHistory = lazy(() => import("./AgentHistory").then((module) => ({ default: module.AgentHistory })));

export interface AgentInput {
  item: CatalogItem;
  variant?: AssetVariant;
}
type Version = { html: string; brief: string; id: string; number: number; operation?: "generated" | "edited" };
type Annotation = { kind: "picking" } | { kind: "point"; version: string; x: number; y: number };
type Ticket = { url: string; session: string };
type DraftPreview =
  | { version: Version; state: "failed" }
  | { version: Version; state: "loading" | "ready"; ticket: Ticket; files: Files };
type Draft = {
  name: string;
  versions: Version[];
  turns: AgentTurn[];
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
  | "source"
  | "publish"
  | "examples"
  | "input"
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
function useDraftPreview(current: Version | undefined) {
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
        const ticket = await invoke<Ticket>("preview_draft", { files });
        if (signal.aborted) {
          await release(ticket);
          return;
        }
        active = ticket;
        setResult({ version: current, state: "loading", ticket, files });
      } catch (e) {
        if (!signal.aborted) {
          setResult({ version: current, state: "failed" });
          reportFailure("预览失败", e, signal);
        }
      }
    });
    return () => {
      controller.abort();
      if (active) void release(active);
    };
  }, [current, attempt]);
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

export function AgentPage({
  items,
  input,
  save,
  added,
  titlebar,
}: {
  items: CatalogItem[];
  input?: AgentInput;
  save: SaveItem;
  added: (id: string) => void;
  titlebar: (tools: ReactNode, workName: string) => ReactNode;
}) {
  const [draft, setDraft] = useState<Draft>(blank);
  const [config, setConfig] = useState<EngineConfig>(defaultEngine);
  const [catalog, setCatalog] = useState<EngineCatalog>({});
  function changeEngine(next: EngineConfig) {
    setConfig(next);
    pendingSave = pendingSave
      .then(() => setting("agent", JSON.stringify(next)))
      .catch((error) => reportFailure("保存失败", error));
  }
  const [examples, setExamples] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [changed, setChanged] = useState(false);
  const [remember, setRemember] = useState(false);
  const [includeFrame, setIncludeFrame] = useState(false);
  const [panel, setPanel] = useState<Panel>();
  const [index, setIndex] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [live, setLive] = useState<LiveTurn>();
  const [annotation, setAnnotation] = useState<Annotation>();
  const [point, setPoint] = useState(0);
  const [captured, setCaptured] = useState<{ id: string; image: string }>();
  const [status, setStatus] = useState("");
  const [review, setReview] = useState("");
  const busy = Boolean(live);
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
  const composerField = useRef<HTMLTextAreaElement>(null);
  const composing = useRef(false);
  const historyHandle = useRef<HTMLButtonElement>(null);
  const annotationTool = useRef<HTMLButtonElement>(null);
  const annotationLayer = useRef<HTMLButtonElement>(null);
  const job = useRef<LiveTurn | undefined>(undefined);
  const selection = useRef(0);
  const active = draft.versions[index];
  const markedPoint = annotation?.kind === "point" && annotation.version === active?.id ? annotation : undefined;
  const { preview, loaded: previewLoaded, retry: retryPreview } = useDraftPreview(active);
  const previewState = active ? preview?.state ?? "loading" : undefined;
  const canSave = previewState === "ready";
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
  function reset(next: Draft, dirty = true) {
    setChanged(dirty);
    setStatus("");
    setIndex(Math.max(0, next.versions.length - 1));
    setHistoryOpen(false);
    followConversation.current = true;
    conversationOffset.current = 0;
    setShowRef(!next.versions.length && Boolean(next.reference?.frames.length));
    setAnnotation(undefined);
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
    setAnnotation(undefined);
  }
  function append(source: string, brief: string, nextBrief = "", run?: LiveTurn) {
    if (!run && source === active?.html) {
      retryPreview();
      setPanel(undefined);
      return;
    }
    const number = (draft.versions.at(-1)?.number ?? 0) + 1;
    const version: Version = { html: source, brief, id: crypto.randomUUID(), number, operation: run ? "generated" : "edited" };
    const { name, summary } = draftMetadata(source);
    setAnnotation(undefined);
    setShowRef(false);
    setIndex(Math.min(draft.versions.length, 9));
    setChanged(true);
    setDraft((previous) => ({
      ...previous, name: previous.name || name, brief: nextBrief,
      versions: [...previous.versions, version].slice(-10),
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
  useLayoutEffect(() => {
    if (annotation?.kind === "picking") annotationLayer.current?.focus({ preventScroll: true });
  }, [annotation]);
  useEffect(() => {
    if (panel || !historyOpen && annotation?.kind !== "picking") return;
    function closeTransient(event: KeyboardEvent) {
      if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      if (annotation?.kind === "picking") {
        setAnnotation(undefined);
        annotationTool.current?.focus({ preventScroll: true });
      } else if (historyOpen) {
        setHistoryOpen(false);
        historyHandle.current?.focus({ preventScroll: true });
      }
    }
    window.addEventListener("keydown", closeTransient);
    return () => window.removeEventListener("keydown", closeTransient);
  }, [annotation, historyOpen, panel]);
  async function choose(item: CatalogItem, variant?: AssetVariant) {
    const current = ++selection.current;
    setWorking(true);
    try {
      if (!item.versionKey) {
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
          setPanel("choose");
          return;
        }
      }
      const code = await componentCode(item, variant?.id);
      if (selection.current !== current) return;
      reset({
        ...blank(),
        mode: "tweak",
        name: item.name + (variant ? " · " + variant.label : "") + " · 微调",
        original: code,
        versions: [{ id: crypto.randomUUID(), number: 1, brief: "原件", html: code }],
        reference: {
          label: item.name + (variant ? " · " + variant.label : ""),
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
      .then(() =>
        Promise.all([readSetting("agent"), readSetting("draft"), readSetting("examples")]),
      )
      .then(([prefs, text, saved]) => {
        if (!alive) return;
        if (prefs) setConfig(normalizeEngine(JSON.parse(prefs)));
        if (saved) setExamples(JSON.parse(saved));
        const restored = unwrapDraft(text);
        reset(restored, false);
        if (input) void choose(input.item, input.variant);
      })
      .catch(report)
      .finally(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
      selection.current++;
      if (job.current) {
        const { id } = job.current;
        job.current = undefined;
        void invoke("cancel_generation", { id }).catch(() => undefined);
      }
    };
  }, []);
  useEffect(() => {
    if (!loaded || working || !changed) return;
    const content = JSON.stringify(draft);
    if (content.length > 8 * 1024 * 1024) {
      reportFailure("保存失败", "草稿过大，已保留上一次保存的版本。请缩短参考片段");
      return;
    }
    pendingSave = pendingSave
      .then(() => setting("draft", content))
      .catch(() => reportFailure("保存失败", "草稿保存失败，请缩小参考或精简历史"));
  }, [draft, loaded, working, changed]);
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
      void captureFrame(frame)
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
  async function attach(load: Promise<Reference>) {
    const token = ++selection.current;
    setWorking(true);
    try {
      const ref = await load;
      if (selection.current === token) {
        setPoint(0);
        setReview("");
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
      const result = await captureFrame(frame);
      setCaptured({ id: active.id, image: result });
      setIncludeFrame(false);
      setStatus("已保存当前帧");
    } catch (e) {
      report(e);
    }
  }
  async function generate() {
    if (job.current || working) return;
    const { label, ...engine } = engineChoice(config, catalog);
    setPanel(undefined);
    const id = crypto.randomUUID();
    const run: LiveTurn = { id, activity: [], packing: false, phase: "read" };
    job.current = run;
    followConversation.current = true;
    setHistoryOpen(false);
    setLive(run);
    setStatus("");
    const turn: AgentTurn = {
      id,
      brief: draft.brief,
      input: {
        version: active?.number,
        frames: modelFrames.length,
        annotated: Boolean(markedPoint),
        provider: label,
      },
      activity: [],
      result: { state: "running" },
    };
    setChanged(true);
    setDraft((previous) => ({ ...previous, turns: [...previous.turns, turn] }));
    try {
      const request = {
        id,
        ...engine,
        brief:
          draft.brief +
          (markedPoint
            ? "\n用户在当前草稿中的标注位置：从预览左上角算，横向 " + (markedPoint.x * 100).toFixed(1) + "%，纵向 " + (markedPoint.y * 100).toFixed(1) + "%。优先在这个位置附近应用修改。"
            : "") +
          (extraFrame ? "\n最后一帧是当前草稿实拍，请定位与原参考的差异。" : "") +
          (reference?.frames.length
            ? "\n参考帧时间（毫秒）" +
              reference.times.join(",") +
              "，当前选中 " +
              reference.times[point]
            : ""),
        source: [active?.html, reference?.source].filter(Boolean).join("\n"),
        images: modelFrames,
        examples: examples.join("\n"),
      };
      const output = await invoke<string>("generate_component", { request });
      if (job.current?.id === id) append(output, draft.brief, "", job.current);
    } catch (e) {
      if (job.current?.id === id) {
        const { activity, phase } = job.current;
        const stopped = String(e) === "已取消生成";
        const result: TurnResult = { state: stopped ? "stopped" : "failed" };
        setDraft((previous) => ({ ...previous, turns: previous.turns.map((entry) =>
          entry.id === id ? { ...entry, activity, phase, result } : entry) }));
        if (!stopped) report(e);
      }
    } finally {
      if (job.current?.id === id) {
        job.current = undefined;
        setLive(undefined);
      }
    }
  }
  function submit() {
    if (job.current || working || saving || !loaded || panel || composing.current) return;
    if (!draft.brief.trim()) {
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
      item.id = active.id;
      item.status = checked ? "已验证" : "待核验";
      item.cover = captured?.id === active.id ? captured.image : null;
      item.review = {
        note: review,
        reference: reference?.label || "",
        at: reference?.times[point] ?? 0,
        checked,
      };
      await pendingSave;
      await save(item, preview.files);
      if (remember && active.brief) {
        const next = [active.brief, ...examples.filter((x) => x !== active.brief)].slice(0, 8);
        await setting("examples", JSON.stringify(next)).catch(() =>
          reportFailure("保存失败", "组件已保存，偏好保存失败"),
        );
      }
      setChanged(false);
      await setting("draft", "").catch(() => reportFailure("操作失败", "组件已保存，草稿清理失败"));
      added(item.id);
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  }
  const controlsDisabled = working || busy || !loaded || saving;
  return (
    <main className="studio-agent">
      {titlebar(
        <button type="button" className="agent-title" aria-label="工作区工具" title="工作区工具"
          aria-haspopup="dialog" disabled={controlsDisabled} onClick={() => setPanel("tools")}>
          Agent
        </button>,
        (draft.mode === "tweak" ? draft.name.replace(/ · 微调$/, "") : draft.name) || (active ? "草稿 v" + active.number : ""),
      )}
      <div className="agent-columns" data-history={historyOpen} data-chat={draft.turns.length > 0}>
        <section
          ref={conversation}
          className="agent-conversation"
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
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const first = event.dataTransfer.files[0];
            if (first && !controlsDisabled) void attach(referenceFromFile(first));
          }}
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
            ) : !active && (
              <button
                disabled={controlsDisabled}
                aria-label="选择参考"
                onClick={() => file.current?.click()}
              >
                <Paperclip size={34} />
              </button>
            )}
            {annotation?.kind === "picking" && canSave && !showRef && (
              <button
                type="button"
                ref={annotationLayer}
                className="agent-annotation-layer"
                aria-label="标注画布位置"
                onClick={(event) => {
                  const bounds = event.currentTarget.getBoundingClientRect();
                  setAnnotation({
                    kind: "point",
                    version: active.id,
                    x: event.detail === 0 ? 0.5 : Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
                    y: event.detail === 0 ? 0.5 : Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
                  });
                  composerField.current?.focus();
                }}
              />
            )}
            {markedPoint && !showRef && <i className="agent-annotation-pin" aria-label="已标注位置" style={{ left: (markedPoint.x * 100) + "%", top: (markedPoint.y * 100) + "%" }} />}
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
          <form className="composer agent-composer" onSubmit={(event) => {event.preventDefault();submit();}}>
            <input
              type="file"
              ref={file}
              hidden
              accept="image/*,video/*,.html,.js,.tsx,.css,.txt"
              onChange={(event) => {
                const first = event.target.files?.[0];
                event.target.value = "";
                if (first) void attach(referenceFromFile(first));
              }}
            />
            <button className="agent-icon" type="button" disabled aria-label="预留入口"><Plus size={17}/></button>
            <textarea
              ref={composerField}
              rows={1}
              aria-label="制作要求"
              placeholder="发送消息"
              disabled={controlsDisabled}
              value={busy ? "" : draft.brief}
              onChange={(event) => patch({ brief: event.target.value })}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || composing.current ||
                    event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
              onPaste={(event) => {
                const first = event.clipboardData.files[0];
                if (first) {
                  event.preventDefault();
                  void attach(referenceFromFile(first));
                }
              }}
            />
            {loaded && <AgentEngine config={config} onChange={changeEngine} disabled={controlsDisabled} probe={catalog} setProbe={setCatalog} />}
            <div className="agent-compose-actions">
              <button type="button" className="agent-icon" disabled={!canSave || controlsDisabled} ref={annotationTool}
                aria-label={markedPoint ? "清除标注" : "点选标注"} title={markedPoint ? "清除标注" : "点选标注"}
                aria-pressed={Boolean(annotation?.kind === "picking" || markedPoint)}
                onClick={() => {
                  setShowRef(false);
                  setAnnotation(annotation?.kind === "picking" || markedPoint ? undefined : { kind: "picking" });
                }}>
                <Crosshair size={17}/>
              </button>
              {busy ? (
                <button key="stop" type="button" className="agent-icon" aria-label="停止生成" title="停止生成"
                  onClick={(event) => {
                    event.preventDefault();
                    if (job.current) void invoke("cancel_generation", { id: job.current.id }).catch(report);
                  }}>
                  <Square size={17}/>
                </button>
              ) : (
                <button key="send" type="submit" className="agent-icon agent-submit" aria-label="生成草稿" title="生成草稿" disabled={controlsDisabled || !draft.brief.trim()} data-studio-accent>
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
              source: "组件代码",
              choose: "选择组件",
              examples: "制作偏好",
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
              <button onClick={() => { setSelected(undefined); setPanel("choose"); }}><Layers />微调组件</button>
              <button onClick={() => { setHtml(active?.html || reference?.source || ""); setPanel("input"); }}><FileCode2 />编辑 HTML</button>
              <button disabled={!active} onClick={() => setPanel("tone")}><Palette />色彩微调</button>
              <button disabled={!active} onClick={() => setPanel("source")}><CodeXml />查看代码</button>
              <button disabled={!canSave} onClick={() => { setPanel(undefined); void capture(); }}><Camera />当前帧作封面</button>
              <button onClick={() => { setPanel(undefined); file.current?.click(); }}><Paperclip />添加参考文件</button>
              <button onClick={() => setPanel("url")}><Link2 />参考链接</button>
              {(reference || (captured && captured.id === active?.id)) &&
                <button onClick={() => setPanel("reference")}><Layers />参考资料</button>}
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
                    setAnnotation(undefined); setShowRef(!showRef); setPanel(undefined);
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
              <p>将替换当前草稿。已入库的组件会保留。</p>
              <button className="studio-btn-primary" onClick={() => reset(blank())}>
                新建草稿
              </button>
            </div>
          )}
          {panel === "url" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void attach(referenceFromUrl(String(new FormData(e.currentTarget).get("url"))));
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
          {panel === "choose" && (
            <div className="settings-body">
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
                : items
                    .filter((i) => i.revision)
                    .map((item) => (
                      <button
                        key={item.id}
                        className="studio-btn-outline"
                        onClick={() => void choose(item)}
                      >
                        {item.name}
                      </button>
                    ))}
              {!items.some((i) => i.revision) && <p>暂无可微调组件</p>}
            </div>
          )}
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
