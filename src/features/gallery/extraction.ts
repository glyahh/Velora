import { invoke } from "@tauri-apps/api/core";
import { captureArtwork } from "./AgentAnnotations";
import { boxesOf, readScene, type Scene } from "./extractionScene";
import { validate, type NativeSettings } from "./nativeAgent";
import { freshItem, packHtml, type Files } from "./packages";
import type { CatalogItem } from "./catalog";
import type { engineChoice } from "./AgentEngine";
import type { Version } from "./drafts";

export type Mark = { x: number; y: number; w: number; h: number };
export type Target = { name: string; ids: number[]; keep: string; omit: string };
export type Choice = { label: string; ids: number[] };
export type Evidence = { scene: Scene; image: string };
export type ScopeReply = {
  evidence: Evidence;
  status: "ready" | "clarify" | "answer" | "unavailable";
  message: string;
  parts: Target[];
  choices: Choice[];
  boxes: Record<number, Mark>;
};
export type Piece = { name: string; notes: string; html: string; files: Files; cover?: string | null };
export type ExtractionProps = {
  stage: HTMLDivElement;
  version: number;
  engine: string;
  initial: string;
  locate: (brief: string, marks: Mark[], scope: Target[], signal: AbortSignal, previous?: Evidence) => Promise<ScopeReply>;
  extract: (brief: string, scope: Target[], signal: AbortSignal, evidence: Evidence) => Promise<Piece[]>;
  publish: (selected: Piece[]) => Promise<void>;
  close: () => void;
};
type Extracted = { issue: string; parts: { slot: number; html: string; notes: string }[] };
type Submission = { confirmationId: string; items: { entry: CatalogItem; files: Files }[] };

function remark(previous: Scene, marks: Mark[]): Scene {
  if (!marks.length) return previous;
  const [width, height] = previous.viewport;
  return { ...previous, marks: marks.map(mark => {
    const x = Math.round(mark.x * width), y = Math.round(mark.y * height);
    const hit = previous.nodes.filter(([,,,l,t,w,h]) => x >= l && x <= l+w && y >= t && y <= t+h)
      .sort((a,b) => a[5]*a[6] - b[5]*b[6]).slice(0,8).map(node => node[0]);
    return { x, y, w: Math.round(mark.w * width), h: Math.round(mark.h * height), hit };
  }) };
}

export function createExtraction(
  version: Version, engine: ReturnType<typeof engineChoice>, native: NativeSettings | undefined,
  frame: HTMLIFrameElement,
) {
  const { label, ...settings } = engine;
  let pending: Submission | undefined;

  async function send<T>(task: "locate" | "extract", brief: string, scope: Target[], marks: Mark[], signal: AbortSignal, previous?: Evidence) {
    if (settings.provider === "native" && !native) throw Error("请先设置 Studio Agent");
    if (!frame.isConnected) throw Error("当前作品已关闭");
    const scene = previous ? remark(previous.scene, marks) : await readScene(frame, marks, signal);
    const image = previous?.image ?? await captureArtwork(frame);
    signal.throwIfAborted();
    const id = crypto.randomUUID();
    const cancel = () => { void invoke("cancel_generation", { id }).catch(error => console.warn("取消拆分失败", error)); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const output = await invoke<T>("generate_component", {
        request: { ...settings, id, source: version.html, brief, examples: "", images: [image] },
        native: settings.provider === "native" && native
          ? { endpoint: native.endpoint, useKey: native.useKey, history: "" } : undefined,
        extraction: { task, ...scene, scope },
      });
      signal.throwIfAborted();
      if (!frame.isConnected) throw Error("当前作品已关闭");
      return { output, evidence: { scene, image } };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  const locate: ExtractionProps["locate"] = async (brief, marks, scope, signal, previous) => {
    const { output, evidence } = await send<Omit<ScopeReply, "boxes" | "evidence">>("locate", brief, scope, marks, signal, previous);
    return { ...output, evidence, boxes: boxesOf(evidence.scene) };
  };

  const extract: ExtractionProps["extract"] = async (brief, scope, signal, evidence) => {
    const { output } = await send<Extracted>("extract", brief, scope, [], signal, evidence);
    if (output.issue) throw Error(output.issue);
    if (!scope.length || scope.length !== output.parts.length) throw Error("拆分数量与确认范围不符");
    const pieces: Piece[] = [];
    for (const [i, part] of output.parts.entries()) {
      signal.throwIfAborted();
      if (part.slot !== i || !part.html.trim() || part.html.trim() === version.html.trim()) {
        throw Error("拆分结果与原稿或选择范围不符");
      }
      await validate(part.html, signal);
      const files = await packHtml(part.html);
      pieces.push({ html: part.html, notes: part.notes, name: scope[i].name, files });
    }
    return pieces;
  };

  async function persist(selected: Piece[]) {
    if (!selected.length) throw Error("请选择要保存的组件");
    // A lost IPC response must reuse both the confirmation and the exact entries.
    if (!pending || pending.items.length !== selected.length ||
        pending.items.some(({ entry, files }, i) => entry.name !== selected[i].name.trim() || files !== selected[i].files)) {
      pending = { confirmationId: crypto.randomUUID(), items: selected.map(({ name, files, cover }) => ({
        entry: { ...freshItem(name, "组件"), cover }, files,
      })) };
    }
    const batch = pending;
    const saved = await invoke<CatalogItem[]>("save_components", batch);
    if (saved.length !== selected.length || saved.some((item, i) => item.id !== batch.items[i].entry.id)) {
      throw Error("请核对画廊保存结果");
    }
    return saved;
  }
  return { locate, extract, persist, engine: label };
}
