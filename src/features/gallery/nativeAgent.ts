import { invoke } from "@tauri-apps/api/core";
import type { AgentTurn } from "./AgentConversation";
import { packHtml } from "./packages";

export type NativeSettings = {
  endpoint: string;
  useKey: boolean;
  repair: boolean;
  preferences: boolean;
  scope: string;
};
export type Generation = string | { answer: string } | { html: string; summary: string };
type Task = { id: string; source: string; brief: string; examples: string };
type Check = "script" | "empty" | "layout" | "switch" | "offline" | "unchanged";
export type NativePhase = "checking" | "repairing";
const issues: Record<Check, string> = {
  script: "脚本或资源加载失败",
  empty: "画布没有可见内容",
  layout: "页面横向溢出",
  switch: "开关点击后状态没有变化",
  offline: "请使用离线 HTML，将事件写在 script 标签中",
  unchanged: "候选稿没有改动",
};

class CandidateError extends Error {}

export function recentContext(turns: AgentTurn[], scope: string, version?: number) {
  if (!scope) return "";
  const context: string[] = [];
  // Walk the selected version's ancestry. A fork must never inherit its sibling's edits.
  for (let i = turns.length - 1; i >= 0 && context.length < 3; i--) {
    const turn = turns[i];
    if (turn.input?.nativeScope !== scope) continue;
    const result = turn.result;
    let reply: string;
    if (result.state === "answered" && turn.input.version === version) reply = result.answer;
    else if (result.state === "ready" && result.number === version) {
      reply = result.summary;
      version = turn.input.version;
    } else continue;
    const notes = turn.input.annotations?.map(note => note.text) ?? [];
    const request = [turn.brief, ...notes].join(" ").slice(0, 350);
    context.unshift(JSON.stringify({ request, reply: reply.slice(0, 500) }));
  }
  return context.join("\n");
}

// Runs in the offline preview sandbox. Only a fixed result code crosses back.
function inspectCandidate(token: string) {
  let fault = false;
  const fail = () => { fault = true; };
  window.addEventListener("error", fail, true);
  window.addEventListener("unhandledrejection", fail);
  window.addEventListener("securitypolicyviolation", fail);
  const send = (reason: string) => parent.postMessage({ token, reason }, "*");
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  window.addEventListener("load", async () => {
    await delay(220);
    if (fault) return send("script");
    const visible = (el: Element) => {
      const bounds = el.getBoundingClientRect();
      return bounds.width > 0 && bounds.height > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    };
    const body = document.body;
    if (!body || (!body.innerText.trim() && !Array.from(body.querySelectorAll("*")).some(visible))) return send("empty");
    if (document.documentElement.scrollWidth > innerWidth + 2) return send("layout");
    const controls = Array.from(body.querySelectorAll<HTMLElement>('[role="switch"][aria-checked]:not(:disabled):not([aria-disabled="true"])')).filter(visible);
    for (const control of controls.slice(0, 3)) {
      if (!control.isConnected) continue;
      const initial = control.getAttribute("aria-checked");
      control.click();
      await delay(450);
      if (control.isConnected && control.getAttribute("aria-checked") !== (initial === "true" ? "false" : "true")) return send("switch");
    }
    send(fault ? "script" : "ok");
  }, { once: true });
}

function inspectSize(url: string, token: string, width: number, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.referrerPolicy = "no-referrer";
    frame.inert = true;
    frame.setAttribute("aria-hidden", "true");
    frame.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;opacity:0;border:none;height:690px;width:' + width + 'px';
    const finish = (error?: Error) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      window.removeEventListener("message", receive);
      frame.remove();
      if (error) reject(error);
      else resolve();
    };
    const abort = () => finish(new Error("已取消生成"));
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow || event.origin !== "null" || event.data?.token !== token) return;
      const code = event.data.reason;
      if (code === "ok") finish();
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

async function validate(html: string, signal: AbortSignal) {
  const token = crypto.randomUUID();
  const doc = new DOMParser().parseFromString(html, "text/html");
  const probe = doc.createElement("script");
  probe.textContent = "(" + inspectCandidate.toString() + ")(" + JSON.stringify(token) + ")";
  doc.head.prepend(probe);
  const files = await packHtml("<!doctype html>" + doc.documentElement.outerHTML)
    .catch(() => { throw new CandidateError(issues.offline); });
  signal.throwIfAborted();
  const ticket = await invoke<{session: string; url: string}>("preview_draft", { files });
  try {
    for (const width of [1120, 375]) await inspectSize(ticket.url, token, width, signal);
  } finally {
    await invoke("close_preview", { session: ticket.session }).catch(() => undefined);
  }
}

export async function runNative(
  request: Task, settings: NativeSettings, history: string, signal: AbortSignal,
  phase: (name: NativePhase) => void,
): Promise<Generation> {
  const native = { endpoint: settings.endpoint, useKey: settings.useKey, history };
  const payload = { ...request, examples: settings.preferences ? request.examples : "" };
  let repair: string | undefined;
  for (;;) {
    signal.throwIfAborted();
    const output = await invoke<Generation>("generate_component", { request: payload, native: { ...native, repair } });
    signal.throwIfAborted();
    if (typeof output !== "string" && "answer" in output) {
      if (repair) throw new Error("修复未生成作品，原稿已保留");
      return output;
    }
    phase("checking");
    const html = typeof output === "string" ? output : output.html;
    try {
      if (html === request.source) throw new CandidateError(issues.unchanged);
      await validate(html, signal);
      signal.throwIfAborted();
      return output;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof CandidateError) || !settings.repair || repair) throw error;
      repair = error.message;
      phase("repairing");
    }
  }
}
