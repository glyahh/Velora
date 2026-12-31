import { checkAction } from "./checkAction";
import { invoke } from "@tauri-apps/api/core";
import type { AgentTurn } from "./AgentConversation";
import { packHtml } from "./packages";
import { openDraftPreview, releasePreview } from "./preview";

export type NativeSettings = {
  endpoint: string;
  useKey: boolean;
  repair: boolean;
  preferences: boolean;
  language: "auto" | "zh" | "en";
  detail: "auto" | "brief" | "long";
  scope: string;
};
export type Edit = { target: string; group: string; old: string; new: string };
export type Generation = string | { studioAction: "extract" | "save"; version: number | null } | { answer: string } | { html: string; summary: string; edits: Edit[] };
type Task = {
  id: string;
  brief: string;
  source: string;
  referenceSource?: string;
  images: readonly string[];
  examples: string;
};
type Verdict = "ok" | "unverified";
type Check = Exclude<Awaited<ReturnType<typeof checkAction>>, Verdict> | "script" | "empty" | "layout" | "switch" | "offline" | "unchanged";
export type NativePhase = "checking" | "repairing";
const issues: Record<Check, string> = {
  initial: "主操作前的结果可见性与预期不符",
  show: "操作后目标没有显示",
  hide: "操作后目标没有消失",
  change: "操作后成果没有可见变化",
  motion: "松手后目标未继续运动",
  undo: "撤销没有恢复原来的成果",
  script: "脚本或资源加载失败",
  empty: "画布没有可见内容",
  layout: "页面横向溢出",
  switch: "开关点击后状态没有变化",
  offline: "请使用离线 HTML，将事件写在 script 标签中",
  unchanged: "候选稿没有改动",
};

export class CandidateError extends Error {}

export function isCompleteHtml(html: string) {
  let document = html.trimStart();
  while (document.startsWith("<!--")) {
    const end = document.indexOf("-->", 4);
    if (end < 0) return false;
    const comment = document.slice(4, end);
    if (/^(?:>|->)|<!--|--!>|<!-$|\0/.test(comment)) return false;
    document = document.slice(end + 3).trimStart();
  }
  return /^(?:<!doctype\s+html>\s*)?<html[\s>]/i.test(document) && /<\/html>\s*$/i.test(document);
}

export function recentContext(turns: AgentTurn[], scope: string, version?: number) {
  if (!scope) return "";
  const context: string[] = [];
  let ancestorVersion = version;
  for (let i = turns.length - 1; i >= 0 && context.length < 3; i--) {
    const turn = turns[i];
    if (turn.input?.nativeScope !== scope) continue;
    const result = turn.result;
    let reply: string;
    if (result.state === "answered" && turn.input.version === ancestorVersion) reply = result.answer;
    else if (result.state === "ready" && result.number === ancestorVersion) {
      reply = result.summary;
      ancestorVersion = turn.input.version;
    } else continue;
    const notes = turn.input.annotations?.map(note => note.text) ?? [];
    const request = [turn.brief, ...notes].join(" ").slice(0, 350);
    context.unshift(JSON.stringify({ request, reply: reply.slice(0, 500) }));
  }
  return context.join("\n");
}

function inspectCandidate(token: string, exercise: typeof checkAction, declared: boolean, media: boolean, compare = false) {
  if (typeof AudioNode !== "undefined") {
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (this: AudioNode, destination: AudioNode | AudioParam, ...ports: number[]) {
      if (destination instanceof AudioDestinationNode) return destination;
      return Reflect.apply(connect, this, [destination, ...ports]);
    };
  }
  HTMLMediaElement.prototype.play = async function () { this.muted = true; };
  const mute = (el: EventTarget | null) => {
    if (el instanceof HTMLMediaElement && !el.muted) el.muted = true;
  };
  for (const event of ["loadstart", "play", "volumechange"]) {
    document.addEventListener(event, e => mute(e.target), true);
  }
  let fault = false;
  const fail = () => { fault = true; };
  window.addEventListener("error", fail, true);
  window.addEventListener("unhandledrejection", fail);
  window.addEventListener("securitypolicyviolation", fail);
  function appearance() {
    const nodes = document.querySelectorAll("*");
    if (nodes.length > 600 || document.querySelector("canvas,video,svg,iframe")) return;
    return JSON.stringify(Array.from(nodes, el => {
      const css = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      const control = el.matches("button,input");
      return [el.localName, box.left, box.top, box.width, box.height, css.visibility, css.opacity,
        css.backgroundImage, css.transform, css.animation, css.transition, css.filter, css.boxShadow,
        control ? null : [css.backgroundColor, css.borderColor, css.color],
        el.childElementCount === 0 && !el.matches("script,style") ? el.textContent?.slice(0,256) : ""];
    }));
  }
  let initial: string | undefined;
  const send = (reason: string) => parent.postMessage({
    token, reason, initial, final: compare ? appearance() : undefined,
  }, "*");
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  window.addEventListener("load", async () => {
    await delay(220);
    const missing = Array.from(document.images).some(img =>
      img.hasAttribute("data-velora") && img.complete && !img.naturalWidth);
    if (fault || missing) return send("script");
    const visible = (el: Element) => {
      const bounds = el.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    };
    const body = document.body;
    if (!body) return send("empty");
    if (!body.innerText.trim() && !Array.from(body.querySelectorAll("*")).some(visible)) {
      const painted = [body, document.documentElement].some(el => {
        const css = getComputedStyle(el);
        return css.backgroundImage !== "none" || css.backgroundColor !== "rgba(0, 0, 0, 0)";
      });
      return send(painted ? "unverified" : "empty");
    }
    const overflows = () => document.documentElement.scrollWidth > innerWidth + 2;
    if (overflows()) return send("layout");
    if (compare) initial = appearance();
    let result: Awaited<ReturnType<typeof checkAction>> = "unverified";
    const marked = declared || !!body.querySelector("[data-v-check]");
    if (marked) {
      try {
        result = await exercise(declared);
      } catch {
        return send("script");
      }
    }
    if (fault) return send("script");
    if (result !== "ok" && result !== "unverified") return send(result);
    if (overflows()) {
      const controls = Array.from(body.querySelectorAll(
        "[data-v-check],button,input,textarea,select,summary,[href],[role=button],[role=slider],[role=switch],[aria-live],output",
      ));
      for (const control of body.querySelectorAll<HTMLElement>("[data-v-check]")) {
        const id = control.dataset.vCheck?.trim().split(/\s+/)[1];
        const target = id && document.getElementById(id.replace(/^#/, ""));
        if (target) controls.push(target);
      }
      // A moving visual can extend the scroll area without cutting off the task.
      // Keep that candidate available for manual review when its controls and result fit.
      const clipped = controls.some(el => {
        if (!visible(el)) return false;
        const bounds = el.getBoundingClientRect();
        return bounds.left < -2 || bounds.right > innerWidth + 2;
      });
      return send(clipped ? "layout" : "unverified");
    }
    // ARIA switches explicitly declare a binary outcome. Probe only standalone buttons.
    if (!marked) {
      const control = Array.from(body.querySelectorAll<HTMLButtonElement>(
        'button[role="switch"][aria-checked]:enabled:not([aria-disabled="true"])',
      )).find(el => visible(el) && !el.form && !el.closest("[inert]"));
      if (control) {
        const expected = control.getAttribute("aria-checked") === "true" ? "false" : "true";
        control.click();
        await delay(300);
        if (fault) return send("script");
        if (overflows()) return send("layout");
        if (control.isConnected && control.getAttribute("aria-checked") !== expected) return send("switch");
      }
    }
    const interactive = media || marked || body.querySelector(
      "button,input,textarea,select,a[href],summary,canvas,svg[tabindex],[role=button],[role=slider],[role=switch],[contenteditable=true]",
    );
    send(interactive ? result : "ok");
  }, { once: true });
}

function inspectSize(url: string, token: string, width: number, signal: AbortSignal, samples?: Map<number,string>) {
  signal.throwIfAborted();
  return new Promise<Verdict>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.allow = "autoplay 'none'";
    frame.referrerPolicy = "no-referrer";
    frame.inert = true;
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;opacity:0;border:none;height:690px;width:' + width + 'px';
    const finish = (result: Verdict | Error) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      window.removeEventListener("message", receive);
      frame.remove();
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const abort = () => finish(new Error("已取消生成"));
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.origin !== "null" || event.data?.token !== token) return;
      const code = event.data.reason;
      if (samples && typeof event.data.initial === "string" && typeof event.data.final === "string") {
        samples.set(width, JSON.stringify([event.data.initial,event.data.final]));
      }
      if (code === "ok" || code === "unverified") finish(code);
      else if (typeof code === "string" && Object.hasOwn(issues, code)) {
        finish(new CandidateError(width + "px · " + issues[code as Check]));
      }
    };
    const timer = setTimeout(() => finish(new Error("候选预览超时")), 8000);
    signal.addEventListener("abort", abort, { once: true });
    window.addEventListener("message", receive);
    frame.src = url;
    document.body.append(frame);
  });
}

export async function validate(html: string, signal: AbortSignal, canvasWidth?: () => number | undefined, samples?: Map<number,string>) {
  const token = crypto.randomUUID();
  const doc = new DOMParser().parseFromString(html, "text/html");
  const probe = doc.createElement("script");
  // A synthetic gesture cannot unlock audio. Never play a hidden soundtrack or
  // fail an otherwise valid candidate because the browser denied autoplay.
  const media = doc.querySelector("audio,video") || /AudioContext|new\s+Audio\s*\(/.test(html);
  const declared = /data-v-check|\bvCheck\b/.test(html);
  probe.textContent = "(" + inspectCandidate.toString() + ")(" +
    [JSON.stringify(token), checkAction.toString(), declared, !!media, !!samples].join(",") + ")";
  doc.head.prepend(probe);
  const files = await packHtml("<!doctype html>" + doc.documentElement.outerHTML)
    .catch(() => { throw new CandidateError(issues.offline); });
  signal.throwIfAborted();
  const ticket = await openDraftPreview(files);
  try {
    const widths = new Set([1120, 375]);
    const current = canvasWidth?.();
    if (current && current > 0) widths.add(current);
    // Wait for all disposable frames to close before releasing their shared ticket.
    const checks = await Promise.allSettled(Array.from(widths, width => inspectSize(ticket.url, token, width, signal, samples)));
    signal.throwIfAborted();
    let verdict: Verdict = samples && samples.size !== widths.size ? "unverified" : "ok";
    for (const check of checks) {
      if (check.status === "rejected") throw check.reason;
      if (check.value === "unverified") verdict = "unverified";
    }
    return verdict;
  } finally {
    await releasePreview(ticket);
  }
}

export async function runGeneration(
  request: Task, settings: NativeSettings | undefined, history: string, signal: AbortSignal,
  phase: (name: NativePhase) => void,
  canvasWidth: () => number | undefined,
  retainCandidate?: (source: string, issue: string) => void,
  purpose?: "createVisual" | "retry",
): Promise<{ output: Generation; unverified?: true }> {
  const native = settings && { endpoint: settings.endpoint, useKey: settings.useKey, history };
  const { brief } = request;
  const language = settings?.language === "en" ? "用英文回复" : settings?.language === "zh" ? "用中文回复" : "";
  const detail = settings?.detail === "brief" ? "精简回答" : settings?.detail === "long" ? "详细回答" : "";
  const style = [language, detail].filter(Boolean).join("，");
  const payload = {
    ...request,
    brief: style ? `回复偏好（仅限回答和摘要，以本轮明确要求为准）：${style}。\n${brief}` : brief,
    examples: !settings || settings.preferences ? request.examples : "",
  };
  let repair: string | undefined;
  if (purpose) {
    signal.throwIfAborted();
    await invoke("authorize_generation", { request: payload, native, purpose });
  }
  for (;;) {
    signal.throwIfAborted();
    const scoped = purpose ? { ...payload, stage: repair ? "retry" : "draft" } : payload;
    const output = await invoke<Generation>("generate_component", { request: scoped, native: native && { ...native, repair } });
    signal.throwIfAborted();
    if (typeof output !== "string" && ("answer" in output || "studioAction" in output)) {
      if (repair) throw new Error("修复未生成作品，原稿已保留");
      return { output };
    }
    phase("checking");
    const html = typeof output === "string" ? output : output.html;
    try {
      if (!isCompleteHtml(html)) {
        throw new CandidateError("请返回完整的 HTML 文档");
      }
      if (html === request.source) throw new CandidateError(issues.unchanged);
      const verification = await validate(html, signal, canvasWidth);
      signal.throwIfAborted();
      return verification === "unverified" ? { output, unverified: true } : { output };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof CandidateError && html && html !== request.source) retainCandidate?.(html, error.message);
      if (!(error instanceof CandidateError) || purpose !== "retry" || !settings?.repair || repair) throw error;
      repair = error.message;
      phase("repairing");
    }
  }
}
