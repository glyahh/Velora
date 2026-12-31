import { repairPrompt, reviewPrompt, revisionPrompt, viewerPrompt } from "./visionPrompts";

type Target = {
  id: string; role: string; name: string; region: string; check: string; hit: boolean;
  caption?: string; reading?: string | null;
  outputs?: string[];
  left: number; top: number; width: number; height: number;
};
type ViewportTelemetry = {
  width: number;
  height: number;
  scrollW: number;
  scrollH: number;
  overflowX: number;
  overflowY: number;
  straddleClipped?: { text: string; clipPx: number }[];
};
type Scene = {
  items: Target[];
  results: { id: string; text: string; x: number; y: number; pixels?: string; shapes?: number }[];
  text: string;
  viewport?: ViewportTelemetry;
  empty: boolean;
};
export type VisionAction = {
  kind: "click" | "hover" | "drag" | "scroll" | "type" | "key" | "wait" | "stop";
  x?: number; y?: number; toX?: number; toY?: number;
  target?: string; expected?: string;
  text?: string; key?: string; dy?: number; ms?: number;
};
export interface VisionCanvas {
  inspect?(): Promise<Scene | undefined>;
  capture(): Promise<string>;
  act(action: VisionAction): Promise<string[]>;
  close(): Promise<void>;
}
export type Observation = { width: number; image: string; step: number; at: number };
export type ExperienceTrace = {
  frames: Observation[];
  actions: VisionAction[];
  notes: string[];
  hardFailures?: string[];
  verified?: boolean;
};
export type CreativeReview = {
  viewportFacts?: string;
  protectedSingularity?: string;
  keep: string; surprise: string; evidence: string; intent: string;
  decision: "keep" | "refine" | "rethink"; risk: "low" | "high" | "unknown";
};
export type RevisionComparison = { original: ExperienceTrace; candidate: ExperienceTrace };

export function pairedFrames({ original, candidate }: RevisionComparison) {
  const rows: (Observation | undefined)[][] = [];
  for (const step of [0, 1, 2, 3, "narrow"]) {
    const pair = [original, candidate].map(trace => trace.frames.filter(frame =>
      step === "narrow" ? frame.width === 375 : frame.width !== 375 && frame.step === step));
    const count = Math.max(pair[0].length, pair[1].length);
    for (let i = 0; i < count; i++) {
      rows.push(pair.map(frames => i === count - 1 ? frames.at(-1) :
        i < frames.length - 1 ? frames[i] : undefined));
    }
  }
  return rows;
}
export interface VisionRuntime {
  signal: AbortSignal;
  initialUnverified?: boolean;
  open(html: string, signal: AbortSignal, width: number): Promise<VisionCanvas>;
  turn(stage: string, brief: string, source: string, images: string[]): Promise<string>;
  validate(html: string): Promise<"ok" | "unverified">;
  onFailure?(html: string, message: string): void;
}

function object(raw: string) {
  const data = JSON.parse(raw.trim().replace(/^\x60{3}json\s*|\s*\x60{3}$/gi, ""));
  if (!data || typeof data !== "object" || Array.isArray(data)) throw Error("观察结果格式错误");
  return data;
}
function briefText(value: unknown, length = 240) {
  return typeof value === "string" ? value.trim().slice(0, length) : "";
}
export function readAction(raw: string): { action: VisionAction; notice: string } {
  const p = object(raw);
  const action: VisionAction = { kind: p.kind };
  const invalid = () => { throw Error("不支持的画布操作"); };
  const coord = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1000 ? Math.round(n) : invalid();
  if (["click", "drag", "hover"].includes(p.kind) || p.x != null || p.y != null) {
    action.x = coord(p.x);
    action.y = coord(p.y);
  }
  switch (p.kind) {
    case "drag":
      action.toX = coord(p.toX);
      action.toY = coord(p.toY);
      break;
    case "scroll":
      if (!Number.isFinite(p.dy)) invalid();
      action.dy = Math.max(-690, Math.min(690, Math.round(p.dy)));
      break;
    case "wait":
      action.ms = Number.isFinite(p.ms) ? Math.max(50, Math.min(1800, Math.round(p.ms))) : 500;
      break;
    case "key":
      if (!["Enter", "Space", "Tab", "ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(p.key)) invalid();
      action.key = p.key;
      break;
    case "type":
      action.text = briefText(p.text, 64);
      if (!action.text || /[\x00-\x1f]/.test(action.text)) invalid();
      break;
    case "click":
      if (Number.isFinite(p.ms) && p.ms > 0) action.ms = Math.max(100, Math.min(1800, Math.round(p.ms)));
      break;
    case "stop": case "hover": break;
    default: invalid();
  }
  if (briefText(p.target, 120)) action.target = briefText(p.target, 120);
  if (briefText(p.expected, 120)) action.expected = briefText(p.expected, 120);
  return { action, notice: briefText(p.notice, 100) };
}

function images(trace: ExperienceTrace) {
  return trace.frames.map(f => f.image);
}

function reviewFrames(trace: ExperienceTrace) {
  if (trace.frames.length <= 10) return trace.frames;
  const priority = (frame: Observation, i: number) => {
    const { step } = frame;
    if (!step || trace.frames[i + 1]?.step !== step) return 0;
    const action = trace.actions[step - 1];
    const gesture = action.kind === "drag" || (action.kind === "click" && action.ms);
    if (trace.frames[i - 1]?.step !== step) return gesture ? 1 : 3;
    if (gesture && trace.frames[i + 2]?.step !== step) return 2;
    return gesture ? 4 : 5;
  };
  const ranked = trace.frames.map((f, i) => ({ f, rank: priority(f, i) }));
  const retained = new Set(ranked.sort((a, b) => a.rank - b.rank).slice(0, 10).map(item => item.f));
  return trace.frames.filter(f => retained.has(f));
}
type Step = { action: VisionAction; anchor?: Target; verified?: boolean; resultText?: string };

function locate(scene: Scene, action: VisionAction, anchor?: Target) {
  const visible = scene.items.filter(item => item.hit);
  if (anchor) {
    const matches = visible.filter(item => item.role === anchor.role &&
      (anchor.name ? item.name === anchor.name : anchor.id ? item.id === anchor.id :
        anchor.check ? item.check === anchor.check : item.role === "canvas"));
    if (matches.length === 1) return matches[0];
    const exact = matches.filter(item => anchor.id ? item.id === anchor.id :
      !!anchor.region && item.region === anchor.region);
    return exact.length === 1 ? exact[0] : undefined;
  }
  const { x, y } = action;
  if (x == null || y == null) return;
  if (action.target) {
    const compact = (s: string) => s.replace(/\s+/g, "");
    const name = compact(action.target);
    const candidates = visible.filter(item => compact(item.name) === name || compact(item.caption ?? "") === name);
    return candidates.length === 1 ? candidates[0] : undefined;
  }
  const hits = visible.filter(item => x >= item.left && x <= item.left + item.width &&
    y >= item.top && y <= item.top + item.height);
  return hits.find(item => item.check) ?? hits[0];
}

function relocate(action: VisionAction, from: Target, to: Target) {
  const relative = (n: number, start: number, size: number) => {
    const fraction = (n - start) / size;
    return fraction >= 0 && fraction <= 1 ? fraction : .5;
  };
  const clamp = (n: number) => Math.max(0, Math.min(1000, Math.round(n)));
  const x = clamp(to.left + relative(action.x!, from.left, from.width) * to.width);
  const y = clamp(to.top + relative(action.y!, from.top, from.height) * to.height);
  return { ...action, x, y, ...(action.kind === "drag" && {
    toX: clamp(x + (action.toX! - action.x!) * to.width / from.width),
    toY: clamp(y + (action.toY! - action.y!) * to.height / from.height),
  }) };
}

function confirms(step: Step, idle: Scene, before: Scene, after: Scene, original?: Step) {
  const { expected } = step.action;
  if (expected && step.anchor?.reading !== undefined) {
    const linked = (scene: Scene) => {
      const items = scene.items.filter(item => item.id === step.anchor!.id);
      return items.length === 1 ? items[0].reading : null;
    };
    const start = linked(before);
    if (!start || linked(idle) !== start || start === expected || linked(after) !== expected) return false;
  } else if (expected && (idle.text.includes(expected) || before.text.includes(expected) || !after.text.includes(expected))) return false;
  const declaration = step.anchor?.check;
  if (!declaration) return !!expected;
  const [gesture, rawId, effect, extra] = declaration.split(/\s+/);
  if (extra || !rawId || !["click", "input", "drag"].includes(gesture)) return false;
  const id = rawId?.replace(/^#/, "");
  const baseline = idle.results.find(item => item.id === id);
  const initial = before.results.find(item => item.id === id);
  const result = after.results.find(item => item.id === id);
  if (JSON.stringify(baseline) !== JSON.stringify(initial)) return false;
  if (effect === "show") {
    step.resultText = result?.text;
    return !initial && !!result && (!original?.resultText || result.text === original.resultText);
  }
  if (effect === "hide") return !!initial && !result;
  if (effect === "change") {
    const outputs = step.anchor?.outputs?.filter(key => key !== id);
    if (gesture === "click" && outputs?.length && (initial?.shapes || result?.shapes)) {
      if (!initial?.shapes || !result?.shapes || result.shapes === initial.shapes) return false;
      const values: string[] = [];
      for (const key of outputs) {
        const text = (scene: Scene) => scene.results.find(item => item.id === key)?.text;
        const start = text(before), end = text(after);
        if (!start || start !== text(idle) || !end || start === end) return false;
        values.push(end);
      }
      if (expected && !values.some(value => value.includes(expected))) return false;
      step.resultText = JSON.stringify(values);
      return !original || original.resultText === step.resultText;
    }
    if (result?.pixels && initial?.pixels) return result.pixels !== initial.pixels;
    step.resultText = result?.text;
    return !!result?.text && result.text !== initial?.text &&
      (!original?.resultText || result.text === original.resultText);
  }
  if (effect === "move") return !!initial && !!result && (result.x !== initial.x || result.y !== initial.y);
  return false;
}

async function observe(runtime: VisionRuntime, html: string, brief: string, mode: "code" | "visual", replay?: Step[]) {
  const { signal } = runtime;
  const trace: ExperienceTrace = { frames: [], actions: [], notes: [], hardFailures: [] };
  const steps: Step[] = [];
  const start = performance.now();
  const recordViewportIssues = (label: string, scene?: Scene) => {
    const vp = scene?.viewport;
    if (!vp) return;
    if (vp.overflowX > 2) {
      trace.hardFailures!.push(`${label}横向溢出 ${vp.overflowX}px`);
    }
    if (vp.straddleClipped?.length) {
      const sample = vp.straddleClipped.map(item => `"${item.text}"(裁${item.clipPx}px)`).slice(0, 3).join("、");
      trace.hardFailures!.push(`${label}首屏底边纵向腰斩(scrollH=${vp.scrollH}): ${sample}`);
    }
  };
  const add = (image: string, width: number, step: number) => {
    if (!/^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/]+={0,2}$/.test(image)) throw Error("无法取得作品实拍");
    trace.frames.push({ width, image, step, at: Math.round(performance.now() - start) });
  };
  signal.throwIfAborted();
  const board = mode === "visual" ? await runtime.open(html, signal, 1120) : undefined;
  try {
    if (board) add(await board.capture(), 1120, 0);
    let empty = false;
    let wideInspected = false;
    for (let i = 0; i < (replay?.length ?? 3); i++) {
      signal.throwIfAborted();
      const original = replay?.[i];
      let action = original?.action;
      if (!action) {
        const raw = await runtime.turn("look" + i, viewerPrompt(brief, trace.notes.join("\n"), !!board),
          board ? "" : html, images(trace).slice(-1));
        signal.throwIfAborted();
        const answer = readAction(raw);
        action = answer.action;
        trace.notes.push(answer.notice + " " + JSON.stringify(action));
      }
      if (action.kind === "stop") break;
      const idle = await board?.inspect?.();
      if (i === 0) {
        recordViewportIssues("宽屏1120", idle);
        wideInspected = true;
      }
      if (idle?.empty) empty = true;
      if (idle && action.kind !== "wait") await new Promise(resolve => setTimeout(resolve, 120));
      signal.throwIfAborted();
      const before = idle && await board?.inspect?.();
      signal.throwIfAborted();
      const target = before && locate(before, action, original?.anchor);
      const step: Step = { action, anchor: original?.anchor ?? target };
      steps.push(step);
      if ((before || original?.anchor || board && action.target) && action.x != null && action.kind !== "scroll") {
        if (!target || (original && !original.anchor)) {
          trace.notes.push("未能唯一定位操作对象，未验证");
          break;
        }
        action = relocate(action, original?.anchor ?? target, target);
      }
      trace.actions.push(action);
      if (!board) continue;
      const sequence = await board.act(action);
      if (!sequence.length) throw Error("未捕获交互反馈");
      if (action.kind !== "wait") {
        const after = await board.inspect?.();
        step.verified = !!(idle && before && after && (!original || original.verified) &&
          (!step.anchor?.check || target?.check === step.anchor.check) && confirms(step, idle, before, after, original));
        trace.notes.push(step.verified ? "已观察到预期结果" : "预期结果未验证");
      }
      for (const image of sequence) add(image, 1120, i + 1);
    }
    if (!steps.length || !wideInspected) {
      const initialWide = await board?.inspect?.();
      if (!wideInspected) recordViewportIssues("宽屏1120", initialWide);
      if (!steps.length && initialWide?.empty) empty = true;
    }
    trace.verified = !empty && steps.every(step => step.action.kind === "wait" || step.verified);
  } finally {
    await board?.close();
  }
  if (board) {
    signal.throwIfAborted();
    const small = await runtime.open(html, signal, 375);
    try {
      add(await small.capture(), 375, 0);
      const smallScene = await small.inspect?.();
      recordViewportIssues("窄屏375", smallScene);
      if (smallScene?.empty) trace.verified = false;
    }
    finally { await small.close(); }
  }
  signal.throwIfAborted();
  return { trace, steps };
}

export class VisionFault extends Error {}

export function readDocument(raw: string) {
  return raw.trim().replace(/^\x60{3}html\s*|\s*\x60{3}$/gi, "").trim();
}
export async function polishArtwork(runtime: VisionRuntime, source: string, brief: string, mode: "code" | "visual" = "visual") {
  const visual = mode === "visual";
  const { trace: original, steps } = await observe(runtime, source, brief, mode);
  if (runtime.initialUnverified) original.verified = false;
  original.frames = reviewFrames(original);
  const faultLine = original.hardFailures?.length
    ? "\n客观暗房硬故障（必核验）：" + original.hardFailures.join("；")
    : "";
  const history = original.notes.join("\n") + faultLine + (visual ? "\n实拍顺序：" + original.frames.map((f,i) =>
    f.width === 375 ? "窄屏首帧" : !f.step ? "初始" :
      "动作" + f.step + (original.frames[i+1]?.step !== f.step ? "末帧" : "过程")).join("、") : "");
  const frames = images(original);
  const raw = await runtime.turn("review", reviewPrompt(brief, history, visual), visual ? "" : source, frames);
  runtime.signal.throwIfAborted();
  const data = object(raw);
  const protectedSingularity = briefText(data.protectedSingularity);
  const review: CreativeReview = {
    viewportFacts: briefText(data.viewportFacts, 320) || undefined,
    protectedSingularity: protectedSingularity || undefined,
    keep: briefText(data.keep) || protectedSingularity,
    evidence: briefText(data.evidence),
    surprise: briefText(data.surprise) || protectedSingularity,
    risk: data.risk === "low" || data.risk === "high" ? data.risk : "unknown",
    intent: briefText(data.intent),
    decision: data.decision,
  };
  if (!["keep", "refine", "rethink"].includes(review.decision) || (!review.intent && review.decision !== "keep"))
    throw Error("未获得明确的精修方向");
  const hasSingularity = Boolean(protectedSingularity && protectedSingularity !== "无") || Boolean(review.surprise);
  if (!review.evidence || !review.keep ||
      (review.decision === "rethink" && (review.risk !== "low" || (visual && !original.verified) || (hasSingularity && !original.hardFailures?.length)))) {
    review.decision = "keep";
  }
  if (review.decision === "keep") return { original, review };
  const instruction = revisionPrompt(brief, JSON.stringify(review), visual);
  let html = readDocument(await runtime.turn("revise", instruction, source, frames));
  runtime.signal.throwIfAborted();
  if (html === source.trim()) return { original, review };
  let verdict: "ok" | "unverified";
  for (let pass = 0; ; pass++) {
    try {
      if (!/^(?:<!--[\s\S]*?-->\s*)*(?:<!doctype\s+html>\s*)?<html[\s>]/i.test(html) || !/<\/html>$/i.test(html))
        throw new VisionFault("作品不完整");
      verdict = await runtime.validate(html);
      break;
    } catch (error) {
      runtime.signal.throwIfAborted();
      const reason = error instanceof Error ? error.message : String(error);
      runtime.onFailure?.(html, reason);
      if (pass || !html || !(error instanceof VisionFault)) throw error;
      html = readDocument(await runtime.turn("repair", repairPrompt(brief + "\n" + review.intent, reason), html, []));
      runtime.signal.throwIfAborted();
      if (html === source.trim()) return { original, review };
    }
  }
  runtime.signal.throwIfAborted();
  const candidate = visual ? (await observe(runtime, html, brief, mode, steps)).trace : undefined;
  if (candidate) candidate.frames = reviewFrames(candidate);
  if (candidate && (!original.verified || !candidate.verified)) verdict = "unverified";
  const comparison: RevisionComparison | undefined = candidate ? { original, candidate } : undefined;
  return { original, review, html, verdict, comparison };
}
