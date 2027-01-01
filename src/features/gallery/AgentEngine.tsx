import { reportFailure } from "@/components/studio/StudioNotice";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft, Box, Check, ChevronDown, ChevronRight, FileTerminal, Plus,
  RotateCw, Search, Settings2, Trash2, X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import studioAgentIcon from "./studio-agent.svg?url";
import antigravityIcon from "./tool-icons/antigravity.svg?url";
import claudeIcon from "./tool-icons/claude.svg?url";
import codexIcon from "./tool-icons/codex.png";
import cursorIcon from "./tool-icons/cursor.svg?url";
import geminiIcon from "./tool-icons/gemini.png";
import ollamaIcon from "./tool-icons/ollama.png";
import openaiIcon from "./tool-icons/openai.svg?url";
import opencodeIcon from "./tool-icons/opencode.svg?url";
import "./agent-engine.css";
import type { NativeSettings } from "./nativeAgent";

const builtins = {
  native: { name: "veloragent", command: "", models: [] },
  codex: { name: "Codex", command: "codex", models: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna"] },
  claude: { name: "Claude Code", command: "claude", models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2"] },
  antigravity: { name: "Gemini · ACP", command: "agy", models: ["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"] },
  gemini: { name: "Gemini CLI", command: "gemini", models: ["gemini-4-carbon", "gemini-4-neon", "gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-3.1-pro-preview"] },
  opencode: { name: "OpenCode", command: "opencode", models: [] },
  cursor: { name: "Cursor CLI", command: "agent", models: [] },
  local: { name: "Ollama", command: "", models: [] },
  cloud: { name: "OpenAI API", command: "", models: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"] },
} satisfies Record<string, { name: string; command: string; models: string[] }>;

type Builtin = keyof typeof builtins;
type Effort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent";
type CustomTool = { id: string; name: string; command: string; model: string; effort: boolean };
type Tool = { id: string; name: string; command: string; models: readonly string[]; custom?: CustomTool };
export type EngineCatalog = Record<string, { available: boolean; models?: string[]; efforts?: Record<string, string[]> }>;
type Panel = "tools" | "models" | "setup" | "edit" | "remove";
type Form = { name: string; command: string; model: string; port: string; effort: boolean; secret: string };
const defaultCloudModel = "gpt-6.2-sol";
export type EngineConfig = {
  native?: NativeSettings;
  provider: string;
  codex: string;
  local: string;
  cloud: string;
  port: number;
  models: Record<string, string>;
  efforts: Record<string, Record<string, string>>;
  commands: Record<string, string>;
  customTools: CustomTool[];
};

export const defaultEngine: EngineConfig = {
  provider: "native", codex: "", local: "", cloud: "", port: 11434,
  models: {}, efforts: {}, commands: {}, customTools: [],
};

const efforts: Effort[] = ["low", "medium", "high", "xhigh", "max"];
const effortLabels: Record<Effort, string> = { minimal: "最小", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最高", ultra: "超高", persistent: "持久" };
const modelLabels: Record<string, string> = {
  "claude-opus-5-5": "Opus 5.5", "claude-sonnet-5-5": "Sonnet 5.5", "claude-haiku-5-5": "Haiku 5.5",
  "claude-fable-5-2": "Fable 5.2", "gemini-4-carbon": "Gemini 4 Carbon", "gemini-4-neon": "Gemini 4 Neon",
  "gemini-4-hydrogen": "Gemini 4 Hydrogen", "gemini-3.8-flash": "Gemini 3.8 Flash",
  "gemini-3.5-flash-lite": "Gemini 3.5 Flash Lite", "gemini-3.1-pro-preview": "Gemini 3.1 Pro Preview",
  "gpt-5.4": "GPT-5.4", "gpt-5.3-codex": "GPT-5.3 Codex", "gpt-5.4-mini": "GPT-5.4 Mini",
  "gpt-5-mini": "GPT-5 Mini", "claude-sonnet-4-6": "Sonnet 4.6", "claude-opus-4-6": "Opus 4.6",
  "claude-haiku-4-5": "Haiku 4.5", "gemini-3-pro-preview": "Gemini 3 Pro", "gemini-3-flash-preview": "Gemini 3 Flash",
};

function data(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function clean(input: unknown) {
  return typeof input === "string" ? input.trim() : "";
}

function strings(input: unknown) {
  return Object.fromEntries(Object.entries(data(input)).flatMap(([key, value]) => typeof value === "string" ? [[key, value.trim()]] : []));
}

function validPort(port: number) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isBuiltin(id: string): id is Builtin {
  return Object.hasOwn(builtins, id);
}

// null means the store has no record; undefined means its contents need repair.
export function parseEngineSetting(value: string | null): EngineConfig | undefined {
  if (value === null) return defaultEngine;
  try {
    const stored: unknown = JSON.parse(value);
    if (stored && typeof stored === "object" && !Array.isArray(stored)) return normalizeEngine(stored);
  } catch { /* Invalid JSON can be replaced by an explicit settings save. */ }
  return undefined;
}

export function normalizeEngine(input: unknown): EngineConfig {
  const raw = data(input);
  const customTools: CustomTool[] = [];
  if (Array.isArray(raw.customTools)) {
    for (const item of raw.customTools) {
      const value = data(item);
      const id = clean(value.id);
      const name = clean(value.name);
      const command = clean(value.command);
      const model = clean(value.model);
      if (/^custom-[a-z0-9-]+$/i.test(id) && name && command && model && !customTools.some(tool => tool.id === id)) {
        customTools.push({ id, name, command, model, effort: value.effort === true });
      }
    }
  }
  const provider = clean(raw.provider);
  const native = data(raw.native);
  const endpoint = clean(native.endpoint);
  const port = typeof raw.port === "number" && validPort(raw.port) ? raw.port : defaultEngine.port;
  return {
    native: endpoint ? {
      endpoint, scope: clean(native.scope),
      language: native.language === "zh" || native.language === "en" ? native.language : "auto",
      detail: native.detail === "brief" || native.detail === "long" ? native.detail : "auto",
      useKey: native.useKey === true, repair: native.repair === true, preferences: native.preferences === true,
    } : undefined,
    provider: isBuiltin(provider) || customTools.some(tool => tool.id === provider) ? provider : defaultEngine.provider,
    codex: clean(raw.codex), local: clean(raw.local), cloud: clean(raw.cloud), port,
    models: strings(raw.models),
    efforts: Object.fromEntries(Object.entries(data(raw.efforts)).map(([key, value]) => [key, strings(value)])),
    commands: strings(raw.commands),
    customTools,
  };
}

function listTools(config: EngineConfig): Tool[] {
  return [
    ...Object.entries(builtins).map(([id, tool]) => ({ id, ...tool })),
    ...config.customTools.map(custom => ({ ...custom, models: [custom.model], custom })),
  ];
}

export function hasNativeModel(config: EngineConfig) {
  return !!config.native && !!config.models.native;
}

function selectedModel(config: EngineConfig, tool: Tool) {
  if (tool.id === "cloud") return config.cloud || defaultCloudModel;
  if (tool.id === "codex" || tool.id === "local") return config[tool.id];
  return config.models[tool.id] ?? tool.custom?.model ?? "";
}

function setModel(config: EngineConfig, id: string, model: string): EngineConfig {
  if (id === "codex" || id === "local" || id === "cloud") return { ...config, [id]: model };
  return { ...config, models: { ...config.models, [id]: model } };
}

function modelLabel(tool: Tool, model: string) {
  if (/^gpt-\d+(\.\d+)?-(sol|astra|terra|luna)$/.test(model)) {
    return model.replace("gpt", "GPT").replace(/-([a-z])/, (_, letter: string) => " " + letter.toUpperCase());
  }
  if (model) return Object.hasOwn(modelLabels, model) ? modelLabels[model] : model;
  if (tool.id === "local" || tool.id === "native") return "选择模型";
  if (tool.id === "cloud") return "默认模型";
  return "CLI 默认";
}

function availableEfforts(tool: Tool, model: string, catalog: EngineCatalog): readonly Effort[] {
  if (tool.id === "native") return ["low", "medium", "high"];
  if (tool.custom?.effort) return efforts.slice(0, 4);
  if (tool.id === "codex") {
    const supported = catalog.codex?.efforts?.[model];
    if (supported) return (Object.keys(effortLabels) as Effort[]).filter(level => supported.includes(level));
    if (model === "gpt-6.3-astra") return [...efforts, "ultra", "persistent"];
    if (builtins.codex.models.includes(model)) return model.endsWith("-luna") ? efforts : [...efforts, "ultra"];
    if (!model || ["gpt-5.4", "gpt-5.4-mini", "gpt-5.3-codex"].includes(model)) return efforts.slice(0, 4);
  }
  if (tool.id === "cloud") {
    if (builtins.cloud.models.includes(model)) return efforts;
    if (model === "gpt-5-mini") return efforts.slice(0, 3);
    if (model === "gpt-5.4" || model === "gpt-5.4-mini") return efforts.slice(0, 4);
  }
  if (tool.id === "claude") {
    if (builtins.claude.models.includes(model)) return efforts;
    if (model === "claude-opus-4-6" || model === "claude-sonnet-4-6") return ["low", "medium", "high", "max"];
    if (/^claude-(?:opus-4-[78]|(?:opus|sonnet)-5(?:-5)?|haiku-5-5)$/.test(model)) return efforts;
  }
  if (tool.id === "gemini" || tool.id === "antigravity") {
    if (["gemini-4-neon", "gemini-4-hydrogen"].includes(model)) return efforts.slice(0, 4);
    if (["gemini-4-carbon", "gemini-3.8-flash", "gemini-3.1-pro-preview"].includes(model)) return efforts.slice(0, 3);
    if (["gemini-3.5-flash-lite", "gemini-3-flash-preview"].includes(model)) return ["minimal", "low", "medium", "high"];
  }
  return [];
}

export function engineChoice(config: EngineConfig, catalog: EngineCatalog): { label: string; provider: string; model: string; port: number; command?: string; effort?: string } {
  const tool = listTools(config).find(item => item.id === config.provider) ?? { id: "codex", ...builtins.codex };
  const model = selectedModel(config, tool);
  const effort = availableEfforts(tool, model, catalog).find(value => value === config.efforts[tool.id]?.[model]);
  const label = [tool.name, modelLabel(tool, model), effort ? effortLabels[effort] : ""].filter(Boolean).join(" · ");
  return {
    label, provider: tool.custom ? "custom" : tool.id, model, port: config.port,
    command: tool.custom?.command || config.commands[tool.id] || undefined, effort,
  };
}

const toolIcons: Record<Builtin, string> = {
  native: studioAgentIcon,
  codex: codexIcon,
  claude: claudeIcon,
  antigravity: antigravityIcon,
  gemini: geminiIcon,
  opencode: opencodeIcon,
  cursor: cursorIcon,
  local: ollamaIcon,
  cloud: openaiIcon,
};

function ToolIcon({ id }: { id: string }) {
  return isBuiltin(id) ? <img className="engine-tool-icon" src={toolIcons[id]} alt="" />
    : <FileTerminal aria-hidden="true"/>;
}

function EffortIndicator({ effort, levels }: { effort?: Effort; levels: readonly Effort[] }) {
  const rank = effort ? levels.indexOf(effort) + 1 : 0;
  const step = 360 / levels.length;
  const gap = levels.length === 1 ? 0 : Math.min(13, step * .24);
  const segments = levels.map((_, index) => {
    const start = index * step;
    const end = (index + 1) * step;
    const color = index < rank ? "var(--engine-strength-lit)" : "var(--engine-strength-dim)";
    return `${color} ${start}deg ${end - gap}deg, transparent ${end - gap}deg ${end}deg`;
  });
  return <span className="engine-strength" aria-hidden="true">
    <i className="engine-strength-ring" style={{ backgroundImage: `conic-gradient(from ${gap / 2}deg, ${segments.join(", ")})` }}/>
  </span>;
}

// Only the fill moves. The native range and the white knob stay outside the particle layer.
function EffortFlow() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const fill = canvas.parentElement!.parentElement!, span = fill.parentElement!;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const light = ctx.createLinearGradient(-56, 0, 56, 0);
    for (let i = 0; i <= 20; i++) light.addColorStop(i / 20, `rgba(255,249,240,${.06 * (1 - Math.cos(Math.PI * i / 10))})`);
    let frame = 0, previous = 0, clock = 0, center = -56;
    let width = 0, distance = 0;
    const draw = (now: number) => {
      const dt = previous ? Math.min(50, now - previous) / 1000 : 0;
      previous = now;
      const fraction = distance / width, power = fraction ** 2, x = distance + 16;
      clock += dt * (.28 + 1.7 * power);
      center += dt * (90 + 90 * fraction);
      if (center > x + 146 + 90 * fraction) center = -56;
      ctx.clearRect(0, 0, width + 32, 32);
      ctx.fillStyle = "#fff4ce";
      for (let a = 2; a < x; a += 4) {
        const d = x - a, w = Math.exp(-d / 68), wave = Math.cos(d * .095 + clock * 2 * Math.PI);
        ctx.globalAlpha = .09 + w * (.2 + .11 * wave);
        for (let b = 2; b < 32; b += 4) ctx.fillRect(a + w * wave * 2, b + w * (b - 16) * .13, 1.35, 1.35);
      }
      ctx.globalAlpha = 1;
      ctx.translate(center, 0);
      ctx.fillStyle = light;
      ctx.fillRect(-center, 0, x, 32);
      ctx.translate(-center, 0);
      ctx.lineCap = "round";
      ctx.strokeStyle = "#ffdea1";
      for (let n = 0; n < 96; n++) {
        const seed = n * .618034 % 1, side = n % 2 ? 1 : -1, lane = n * .41421356 % 1;
        const u = (seed + clock * (.74 + .38 * lane)) % 1;
        const f = Math.min(1, u / .85), bend = Math.max(0, (u - .85) / .15);
        const y = side * (1 + lane * 14) * (1 - .64 * f ** 4);
        const angle = Math.asin(y / 14.8) + side * bend * 1.15;
        const radius = 14.8 + bend * 2;
        const px = (x - radius * Math.cos(angle)) * (.48 * f + .52 * f * f);
        const py = 16 + radius * Math.sin(angle);
        const length = (1 + power * (2 + 10 * seed) * f) * (1 - bend);
        ctx.globalAlpha = (.13 + .56 * power) * (.24 + .76 * seed) * f * (1 - bend);
        ctx.lineWidth = .62 + lane * .82;
        ctx.beginPath();
        ctx.moveTo(px - length, py + side * length * f ** 4 * .1);
        ctx.lineTo(px, py);
        ctx.stroke();
      }
      ctx.strokeStyle = "#ffeecb";
      ctx.lineWidth = 1;
      for (let i = 0; i < 3; i++) {
        const phase = (clock + i * .057) % 1;
        ctx.globalAlpha = power * phase ** 3 * .19;
        ctx.beginPath();
        ctx.arc(x - (1 - phase) ** 1.5 * 170, 16, 15.5 + i * 2, 2.13, 4.15);
        ctx.stroke();
      }
      frame = requestAnimationFrame(draw);
    };
    const sync = () => {
      if (motion.matches || document.hidden || !distance || !width) {
        cancelAnimationFrame(frame);
        frame = previous = 0;
        ctx.clearRect(0, 0, width + 32, 32);
      } else if (!frame) frame = requestAnimationFrame(draw);
    };
    const observer = new ResizeObserver(entries => {
      for (const entry of entries) {
        if (entry.target === fill) distance = entry.contentRect.width;
        else {
          width = entry.contentRect.width;
          const scale = Math.min(devicePixelRatio, 2);
          canvas.style.width = `${width + 32}px`;
          canvas.width = Math.ceil((width + 32) * scale);
          canvas.height = Math.ceil(32 * scale);
          ctx.setTransform(scale, 0, 0, scale, 0, 0);
        }
      }
      sync();
    });
    observer.observe(span);
    observer.observe(fill);
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return <div className="effort-flow" aria-hidden="true"><canvas ref={ref} /></div>;
}

function EffortSlider({ levels, effort, select }: {
  levels: readonly Effort[];
  effort?: Effort;
  select: (level?: Effort, dismiss?: boolean) => void;
}) {
  const [drag, setDrag] = useState<number>();
  const tail = useRef<SVGSVGElement>(null);
  const last = levels.length - 1;
  const selected = effort ? levels.indexOf(effort) : -1;
  const position = drag ?? Math.max(0, selected);
  const index = drag === undefined ? selected : Math.round(drag);
  const label = index < 0 ? "默认" : effortLabels[levels[index]];
  const fraction = last ? position / last : 0;
  const color = index < 0 ? "#afa9a4" : `rgb(${255 - 9 * fraction} ${210 - 146 * fraction} ${167 * (1 - fraction) ** 2 + 12 * fraction})`;
  const reduced = useRef<MediaQueryList | null>(null);

  function move(input: HTMLInputElement) {
    const next = input.valueAsNumber;
    if (drag === undefined) return select(levels[Math.round(next)]);
    reduced.current ??= matchMedia("(prefers-reduced-motion: reduce)");
    if (tail.current && next !== drag && !reduced.current.matches) {
      const stretch = Math.sign(next - drag) * Math.min(1, Math.abs(next - drag) / last * 24);
      tail.current.getAnimations().forEach(animation => animation.cancel());
      tail.current.animate([{ transform: `scaleX(${stretch})` }, { transform: "scaleX(0)" }], 150);
    }
    setDrag(next);
  }

  return <>
    <div className="engine-board-head">
      <b>思考强度</b>
      <button type="button" title="恢复默认" aria-label="恢复默认思考强度" data-power="" aria-pressed={index < 0}
        onClick={() => select(undefined)}><RotateCw/></button>
      <span>{label}</span>
    </div>
    {last > 0 && <div className="effort-track" data-dragging={drag !== undefined || undefined}>
      <div className="effort-span">
        {levels.map((level, i) => <i key={level} style={{ left: `${100 * i / last}%` }}/>)}
        <div className="effort-fill" style={{ width: `${100 * fraction}%`, backgroundColor: color }}>
          <EffortFlow />
          <div className="effort-knob" style={{ color }}>
            <svg ref={tail} viewBox="0 0 46 28" aria-hidden="true"><path fill="white" d="M46 0C32 0 34 7 21 7H8a7 7 0 0 0 0 14h13c13 0 11 7 25 7Z"/></svg>
            {index === last ? <svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0Q8 8 16 8Q8 8 8 16Q8 8 0 8Q8 8 8 0"/></svg>
              : Array.from({ length: index + 1 }, (_, i) => <i key={i}/>)}
          </div>
        </div>
      </div>
      <input type="range" aria-label="思考强度" aria-valuetext={label} min={0} max={last} step="any" value={position}
        onPointerDown={event => {
          if (event.isPrimary && event.button === 0) setDrag(position);
        }}
        onChange={event => move(event.currentTarget)}
        onPointerUp={event => {
          if (!event.isPrimary || drag === undefined) return;
          setDrag(undefined);
          select(levels[Math.round(event.currentTarget.valueAsNumber)]);
        }}
        onPointerCancel={() => setDrag(undefined)}
        onKeyDown={event => {
          const next = event.key === "Home" ? 0 : event.key === "End" ? last
            : ["ArrowLeft", "ArrowDown", "PageDown"].includes(event.key) ? index - 1
            : ["ArrowRight", "ArrowUp", "PageUp"].includes(event.key) ? index + 1 : undefined;
          if (next !== undefined) {
            event.preventDefault();
            select(levels[Math.max(0, Math.min(last, next))]);
          } else if (event.key === "Enter") {
            event.preventDefault();
            select(levels[index], true);
          }
        }}/>
    </div>}
    <div className="effort-stops">
      {levels.map((level, i) => <button key={level} type="button" data-power={level} aria-pressed={i === index}
        onClick={() => select(level, true)}>{effortLabels[level]}</button>)}
    </div>
  </>;
}

export function AgentEngine({ config, onChange, onNativeSettings, disabled, probe, setProbe }: {
  probe: EngineCatalog;
  setProbe: (value: EngineCatalog) => void;
  config: EngineConfig;
  onChange: (next: EngineConfig) => void;
  onNativeSettings: (selectNative?: boolean) => void;
  disabled: boolean;
}) {
  const [panel, setPanel] = useState<Panel>();
  const [subject, setSubject] = useState<Tool>();
  const [form, setForm] = useState<Form>({ name: "", command: "", model: "", port: "", effort: false, secret: "" });
  const [back, setBack] = useState<"tools" | "setup" | "models">("tools");
  const [search, setSearch] = useState("");
  const [searching, setSearching] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const detection = useRef(0);
  const ranProbe = useRef(false);
  const writing = useRef(false);
  const dialogId = useId();
  const tools = listTools(config);
  const tool = tools.find(item => item.id === config.provider) ?? tools[0];
  const model = selectedModel(config, tool);
  const allowed = tool.id === "native" && !model ? [] : availableEfforts(tool, model, probe);
  const detected = probe[tool.id]?.models;
  const effort = allowed.find(level => level === config.efforts[tool.id]?.[model]);
  const effortLabel = effort ? effortLabels[effort] : "默认";
  const manualModel = search.trim();
  const query = manualModel.toLowerCase();
  const requiresModel = tool.id === "local" || tool.id === "cloud" || !!tool.custom;
  const defaults = requiresModel || tool.id === "native" ? [] : [""];
  const modelChoices = [...new Set([...(model ? [model] : []), ...(detected ?? []), ...defaults, ...tool.models])]
    .filter(value => {
      if (!value && requiresModel) return false;
      return value.toLowerCase().includes(query) || modelLabel(tool, value).toLowerCase().includes(query);
    });
  const canUseManual = manualModel && !modelChoices.includes(manualModel);
  function priority(item: Tool) {
    if (item.id === tool.id) return 0;
    if (item.custom || config.commands[item.id] || config.models[item.id] ||
        (item.id === "native" && config.native) || (item.id === "local" && config.local) ||
        (item.id === "cloud" && config.cloud) || (item.id === "codex" && config.codex)) return 1;
    return 2;
  }
  const orderedTools = [...tools].sort((a,b) => priority(a) - priority(b));
  const title = panel && {
    tools: "AI 工具", setup: "模型设置", models: tool.name,
    edit: subject?.name || "自定义 CLI", remove: "移除工具",
  }[panel];

  function go(next?: Panel) {
    setPanel(next);
    setSearch("");
    setSearching(false);
    if (next !== "edit") setForm(current => current.secret ? { ...current, secret: "" } : current);
  }

  function close(restore: boolean) {
    go();
    if (restore) trigger.current?.focus({ preventScroll: true });
  }

  async function scan(next: EngineConfig, reportError: boolean, codexOnly = false) {
    const attempt = ++detection.current;
    ranProbe.current = !codexOnly;
    setScanning(true);
    const commands = Object.fromEntries([
      ...Object.entries(next.commands),
      ...next.customTools.map(item => [item.id, item.command]),
    ]);
    try {
      const result = await invoke<EngineCatalog>("detect_agent_tools", { commands, port: next.port, codexOnly });
      if (attempt === detection.current) setProbe(codexOnly ? { ...probe, ...result } : result ?? {});
    } catch (error) {
      if (attempt === detection.current) {
        ranProbe.current = false;
        if (reportError) reportFailure("读取失败", error);
      }
    } finally {
      if (attempt === detection.current) setScanning(false);
    }
  }

  function configure(item: Tool, previous: typeof back) {
    if (item.id === "native") {
      close(true);
      onNativeSettings(previous === "tools");
      return;
    }
    setSubject(item);
    setBack(previous);
    setForm({
      name: item.name, command: item.custom?.command || config.commands[item.id] || item.command,
      model: selectedModel(config, item), port: String(config.port), effort: item.custom?.effort ?? false, secret: "",
    });
    go("edit");
  }

  function changeEffort(level?: Effort) {
    onChange({
      ...config, efforts: { ...config.efforts, [tool.id]: { ...config.efforts[tool.id], [model]: level ?? "" } },
    });
  }

  function apply(next: EngineConfig) {
    onChange(next);
    close(true);
  }

  function chooseModel(next: string) {
    if (next !== model) onChange(setModel(config, tool.id, next));
    if (availableEfforts(tool, next, probe).length) go("models");
    else close(true);
  }

  async function save() {
    if (!subject || writing.current || disabled) return;
    const id = subject.id;
    let next = { ...config, provider: id };
    const name = form.name.trim();
    const command = form.command.trim();
    const chosen = form.model.trim();
    const secret = form.secret.trim();
    if (subject.custom) {
      if (!name || !command || !chosen) {
        reportFailure("保存失败", "请填写名称、命令或路径和模型");
        return;
      }
      if (tools.some(item => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) {
        reportFailure("保存失败", "名称已存在");
        return;
      }
      const custom = { id, name, command, model: chosen, effort: form.effort };
      const existing = config.customTools.some(item => item.id === id);
      next.customTools = existing ? config.customTools.map(item => item.id === id ? custom : item) : [...config.customTools, custom];
    } else if (id === "local") {
      const port = Number(form.port);
      if (!chosen) {
        reportFailure("保存失败", "请填写本机模型名称");
        return;
      }
      if (!/^\d+$/.test(form.port) || !validPort(port)) {
        reportFailure("保存失败", "请填写 1 到 65535 之间的端口");
        return;
      }
      next.port = port;
    } else if (id !== "cloud") {
      next.commands = { ...config.commands, [id]: command === subject.command ? "" : command };
      if (!next.commands[id]) delete next.commands[id];
    }
    next = setModel(next, id, chosen);
    writing.current = true;
    setSaving(true);
    try {
      if (id === "cloud" && secret) await invoke("save_model_key", { key: secret });
      apply(next);
      void scan(next, false);
    } catch (error) {
      reportFailure("保存失败", error);
    } finally {
      writing.current = false;
      setSaving(false);
    }
  }

  function remove() {
    if (!subject || disabled) return;
    const id = subject.id;
    const next = {
      ...config, provider: config.provider === id ? defaultEngine.provider : config.provider,
      customTools: config.customTools.filter(item => item.id !== id),
      models: { ...config.models }, efforts: { ...config.efforts },
    };
    delete next.models[id];
    delete next.efforts[id];
    onChange(next);
    go("setup");
  }

  useEffect(() => {
    if (!panel) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target) && !writing.current) close(false);
    };
    const blur = () => {
      if (document.activeElement?.tagName === "IFRAME" && !writing.current) close(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || writing.current) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (panel === "edit") go(back);
      else if (panel === "remove") go("edit");
      else if (panel === "setup") go("tools");
      else close(true);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", blur);
    };
  }, [panel, back]);

  useEffect(() => {
    if (disabled) close(false);
  }, [disabled]);

  useLayoutEffect(() => {
    const board = root.current?.querySelector(".engine-board");
    const modelList = panel === "models" && board?.querySelector<HTMLElement>(".engine-choices");
    if (modelList) modelList.scrollTop = 0;
    const target = panel === "edit"
      ? board?.querySelector<HTMLInputElement>("input")
      : board?.querySelector<HTMLButtonElement>(".engine-choice[aria-pressed=true]")
        ?? board?.querySelector<HTMLButtonElement>(".engine-choice, .engine-board-head button");
    target?.focus({ preventScroll: true });
  }, [panel, model]);

  useEffect(() => {
    if (searching) root.current?.querySelector<HTMLInputElement>(".engine-model-filter")?.focus();
  }, [searching]);

  useEffect(() => () => { ++detection.current; }, []);

  useEffect(() => {
    if (config.provider === "codex" && !probe.codex) void scan(config, false, true);
  }, []);

  function open(next: "tools" | "models", button: HTMLButtonElement) {
    if (writing.current) return;
    trigger.current = button;
    if (next === "models" && tool.id === "native" && !hasNativeModel(config)) return configure(tool, "models");
    if (panel === next) {
      close(true);
      return;
    }
    go(next);
    if (next === "models" && tool.id === "local" && !model && !probe.local?.models?.length) setSearching(true);
    if (!ranProbe.current && (next === "tools" || (next === "models" && !["native", "codex"].includes(tool.id)))) void scan(config, false);
  }

  function button(id: "tools" | "models", label: string, value: string, body: ReactNode) {
    const strength = id === "models" && allowed.length > 0 ? effortLabel : undefined;
    return <button className="engine-key" type="button" aria-label={label} title={value} aria-expanded={panel === id}
      aria-description={strength ? `思考强度：${strength}` : undefined} data-effort={strength}
      aria-controls={panel === id ? dialogId : undefined} aria-haspopup="dialog" data-key={id} disabled={disabled || saving}
      onClick={event => open(id, event.currentTarget)}
      onKeyDown={event => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault();
          if (panel !== id) open(id, event.currentTarget);
        }
      }}>
      {body}<ChevronDown className="engine-angle" aria-hidden="true"/>
    </button>;
  }

  function row(item: Tool) {
    const active = item.id === tool.id;
    const available = probe[item.id]?.available;
    const status = available === false ? item.id === "cloud" ? "未配置" : "未检测到" : "";
    return <button key={item.id} type="button" data-tool={item.id} className="engine-choice" aria-pressed={active}
      onClick={() => {
        if (panel === "setup" || available === false || (item.id === "native" && !hasNativeModel(config)) || item.id === "local" && !config.local && !probe.local?.models?.length) {
          configure(item, panel === "setup" ? "setup" : "tools");
        }
        else apply({ ...config, provider: item.id });
      }}>
      <ToolIcon id={item.id}/><span>{item.name}</span>
      {status && <small className="engine-tail">{status}</small>}
      {panel === "setup" ? <ChevronRight className="engine-row-end"/> : active ? <Check className="engine-row-end engine-tick"/> : null}
    </button>;
  }

  function field(label: string, field: "name" | "command" | "model" | "port" | "secret", placeholder?: string) {
    const secret = field === "secret";
    return <label>{label}<input aria-label={label} type={secret ? "password" : "text"} autoComplete="off"
      inputMode={field === "port" ? "numeric" : undefined} value={form[field]} disabled={saving}
      maxLength={field === "port" ? 5 : field === "name" ? 80 : 1024} placeholder={placeholder}
      onChange={event => setForm({ ...form, [field]: event.target.value })}/></label>;
  }

  function addCustom() {
    const id = `custom-${crypto.randomUUID()}`;
    configure({ id, name: "", command: "", models: [], custom: { id, name: "", command: "", model: "", effort: false } },
      panel === "setup" ? "setup" : "tools");
  }

  return <div className="engine" ref={root}>
    {button("tools", "AI 工具", tool.name, <><ToolIcon id={tool.id}/><span className="engine-tool-name">{tool.name}</span></>)}
    {button("models", "选择模型", modelLabel(tool, model), <>
      {allowed.length === 0 && <Box aria-hidden="true" className="engine-model-icon"/>}
      <span className="engine-model-name">{modelLabel(tool, model)}</span>
      {allowed.length > 0 && <EffortIndicator effort={effort} levels={allowed}/>}
    </>)}
    {panel && !disabled && <section key={panel} id={dialogId} role="dialog" aria-label={title} className={`engine-board engine-${panel}`}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
            (event.target as HTMLElement).closest(".engine-effort")) return;
        const input = event.target instanceof HTMLInputElement;
        if (event.key === "Enter" && input) {
          event.preventDefault();
          if (panel === "edit") void save();
          else event.currentTarget.querySelector<HTMLButtonElement>(".engine-choice")?.click();
          return;
        }
        if (panel === "edit" || event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const options = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".engine-choice:enabled"));
        if (!options.length) return;
        event.preventDefault();
        const index = options.findIndex(option => option === event.target);
        const next = index === -1 ? event.key === "ArrowDown" ? 0 : options.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length;
        options[next].focus();
      }}>
      <div className="engine-board-head">
        {(panel === "setup" || panel === "edit" || panel === "remove") &&
          <button type="button" aria-label="返回" disabled={saving} onClick={() => go(panel === "setup" ? "tools" : panel === "edit" ? back : "edit")}><ArrowLeft/></button>}
        <b>{title}</b>
        {panel === "tools" && <>
          <button type="button" aria-label="重新检测" title="重新检测" disabled={scanning} onClick={() => { void scan(config, true); }}>
            <RotateCw className={scanning ? "engine-turn" : undefined}/>
          </button>
          <button type="button" aria-label="模型设置" title="模型设置" onClick={() => tool.id === "native" ? configure(tool, "setup") : go("setup")}><Settings2/></button>
        </>}
        {panel === "models" && tool.id !== "native" && <button type="button" aria-label="搜索模型" title="搜索模型" aria-expanded={searching}
          onClick={() => { setSearching(!searching); setSearch(""); }}><Search/></button>}
        {panel === "edit" && config.customTools.some(item => item.id === subject?.id) &&
          <button type="button" aria-label="移除" disabled={saving} onClick={() => go("remove")}><Trash2/></button>}
        {panel !== "tools" && <button type="button" aria-label="关闭" disabled={saving} onClick={() => close(true)}><X/></button>}
      </div>
      {(panel === "tools" || panel === "setup") && <>
        {scanning && panel === "tools" && <div className="engine-scan" role="status">正在检测</div>}
        <div className="engine-choices">{orderedTools.map(row)}</div>
        <hr/><button className="engine-choice engine-secondary" type="button" onClick={addCustom}><Plus/>自定义 CLI</button>
      </>}
      {panel === "models" && <>
        {searching && <input className="engine-model-filter"
          aria-label="查找模型" autoComplete="off" placeholder="搜索或输入模型 ID" value={search} onChange={event => setSearch(event.target.value)}/>}
        <div className="engine-choices">
          {modelChoices.map(item => <button key={item} type="button" className="engine-choice" data-model={item} aria-pressed={item === model}
            onClick={() => chooseModel(item)}>
            <span>{modelLabel(tool, item)}</span>
            {tool.id === "codex" && detected?.length && tool.models.includes(item) && !detected.includes(item)
              ? <small className="engine-tail" title="官方型号，本机列表尚未收录">官方</small> : null}
            {item === model && <Check className="engine-row-end engine-tick"/>}
          </button>)}
          {canUseManual && <button className="engine-choice" type="button" onClick={() => chooseModel(manualModel)}>
            <Plus/><span>使用 {manualModel}</span>
          </button>}
          <button className="engine-choice engine-secondary" type="button" onClick={() => configure(tool, "models")}><Settings2/>模型设置</button>
        </div>
        {allowed.length > 0 && <div className="engine-effort" role="group" aria-label="思考强度">
          <EffortSlider key={`${tool.id}:${model}:${allowed.join(",")}`} levels={allowed} effort={effort}
            select={(level, dismiss) => {
              if (level !== effort || (!level && config.efforts[tool.id]?.[model])) changeEffort(level);
              if (dismiss) close(true);
            }}/>
        </div>}
      </>}
      {panel === "edit" && subject && <div className="engine-fields" aria-busy={saving}>
        {subject.custom && field("名称", "name")}
        {!["local","cloud"].includes(subject.id) && field("命令或路径", "command", subject.command)}
        {field("模型", "model", modelLabel(subject, ""))}
        {subject.id === "local" && field("本机 Ollama 端口", "port")}
        {subject.id === "cloud" && field("API 密钥", "secret")}
        {subject.custom && <button type="button" role="switch" aria-checked={form.effort} disabled={saving}
          onClick={() => setForm({ ...form, effort: !form.effort })}>思考强度<i/></button>}
        <div className="engine-field-bottom">
          <button type="button" disabled={saving} onClick={() => go(back)}>取消</button>
          <button className="engine-commit" type="button" disabled={saving} onClick={() => { void save(); }}>保存设置</button>
        </div>
      </div>}
      {panel === "remove" && subject && <div className="engine-fields">
        <span>{subject.name}</span>
        <div className="engine-field-bottom"><button type="button" onClick={() => go("edit")}>取消</button>
          <button className="engine-commit" type="button" onClick={remove}>移除</button></div>
      </div>}
    </section>}
  </div>;
}

export function ReplayModel({config,catalog,change}:{
  config:EngineConfig; catalog:EngineCatalog; change:(next:EngineConfig)=>void
}){
  const tools=listTools(config).filter(t=>t.id===config.provider || t.custom ||
    (t.id==="native" ? hasNativeModel(config) : catalog[t.id]?.available || !!config.commands[t.id]))
  const tool=tools.find(t=>t.id===config.provider)??tools[0]
  const model=selectedModel(config,tool)
  const levels=availableEfforts(tool,model,catalog)
  return <div className="replay-options">
    <select aria-label="重发模型" title={engineChoice(config,catalog).label} value={JSON.stringify([tool.id,model])}
      onChange={e=>{
        const [provider,id]=JSON.parse(e.target.value)
        change(setModel({...config,provider},provider,id))
      }}>
      {tools.map(t=>{
        const models=[...new Set([selectedModel(config,t),...(catalog[t.id]?.models??[]),...t.models].filter(Boolean))]
        return models.length>0 && <optgroup key={t.id} label={t.name}>
          {models.map(id=><option key={id} value={JSON.stringify([t.id,id])}>{modelLabel(t,id)}</option>)}
        </optgroup>
      })}
    </select>
    {levels.length>0 && <select aria-label="重发思考强度" title="思考强度"
      value={engineChoice(config,catalog).effort??""} onChange={e=>change({...config,efforts:{
        ...config.efforts,[tool.id]:{...config.efforts[tool.id],[model]:e.target.value}
      }})}>
      <option value="">默认</option>
      {levels.map(level=><option key={level} value={level}>{effortLabels[level]}</option>)}
    </select>}
  </div>
}
