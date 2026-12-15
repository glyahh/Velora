import { reportFailure } from "@/components/studio/StudioNotice";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowLeft, Box, Check, ChevronDown, ChevronRight, Cloud, FileTerminal, Laptop, Plus,
  RotateCw, Search, Settings2, Terminal, Trash2, X,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import studioAgentIcon from "./studio-agent.svg?url";
import "./agent-engine.css";
import type { NativeSettings } from "./nativeAgent";

const builtins = {
  native: { name: "Studio Agent", command: "", models: [] },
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
type Panel = "tools" | "models" | "effort" | "setup" | "edit" | "remove";
type Form = { name: string; command: string; model: string; port: string; effort: boolean; secret: string; endpoint?: string; repair?: boolean; preferences?: boolean; forget?: boolean };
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
  provider: "codex", codex: "", local: "", cloud: "", port: 11434,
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
    if (supported) return [...efforts, "ultra", "persistent"].filter((v): v is Effort => supported.includes(v));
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

function ToolIcon({ id }: { id: string }) {
  if (id === "claude") {
    return <svg viewBox="0 0 24 24" fill="#e68b67" aria-hidden="true">
      {Array.from({ length: 12 }, (_, i) =>
        <path key={i} transform={`rotate(${i * 30} 12 12)`} d={`M10.5 12L10.5 ${i % 3 === 1 ? 2 : 0} 13.3 1.2 12.9 12Z`}/>)}
    </svg>;
  }
  if (id === "codex") {
    return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="1.9" aria-hidden="true">
      <path d="M6.2 20a5.9 5.9 0 0 1-2.7-11A8 8 0 0 1 18.9 8a6.3 6.3 0 0 1-2 12Z"/>
      <path d="m7 10 3 2.6-3 2.6m5.6 0h4"/>
    </svg>;
  }
  if (id === "gemini" || id === "antigravity") {
    return <svg viewBox="0 0 24 24" fill="#9db9ef" aria-hidden="true"><path d="M12 0Q13 11 24 12Q13 13 12 24Q11 13 0 12Q11 11 12 0"/></svg>;
  }
  if (id === "native") return <img className="studio-agent-icon" src={studioAgentIcon} alt="" />;
  const icon = { cursor: Box, local: Laptop, opencode: Terminal, cloud: Cloud };
  const Icon = Object.hasOwn(icon, id) ? icon[id as keyof typeof icon] : FileTerminal;
  return <Icon aria-hidden="true"/>;
}

function Bars({ effort, levels }: { effort?: Effort; levels: readonly Effort[] }) {
  return <span className="engine-levels" aria-hidden="true">
    {levels.map((value, index) => (
      <i key={value} style={{ height: 4 + 10 * index / Math.max(1, levels.length - 1), opacity: effort && index <= levels.indexOf(effort) ? 1 : .24 }}/>
    ))}
  </span>;
}

export function AgentEngine({ config, onChange, disabled, probe, setProbe }: {
  probe: EngineCatalog;
  setProbe: (value: EngineCatalog) => void;
  config: EngineConfig;
  onChange: (next: EngineConfig) => void;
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
  const allowed = availableEfforts(tool, model, probe);
  const detected = probe[tool.id]?.models;
  const effort = allowed.find(level => level === config.efforts[tool.id]?.[model]);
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
    tools: "AI 工具", setup: "模型设置", models: tool.name, effort: "思考强度",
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
    setSubject(item);
    setBack(previous);
    setForm({
      name: item.name, command: item.custom?.command || config.commands[item.id] || item.command,
      endpoint: config.native?.endpoint, preferences: config.native?.preferences, repair: config.native?.repair,
      model: selectedModel(config, item), port: String(config.port), effort: item.custom?.effort ?? false, secret: "",
    });
    go("edit");
  }

  function apply(next: EngineConfig) {
    onChange(next);
    close(true);
  }

  async function save() {
    if (!subject || writing.current || disabled) return;
    const id = subject.id;
    let next = { ...config, provider: id };
    const name = form.name.trim();
    const command = form.command.trim();
    const chosen = form.model.trim();
    const endpointInput = form.endpoint?.trim();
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
    } else if (id === "native") {
      if (!endpointInput || !chosen) {
        reportFailure("保存失败", "请填写 API 地址和模型");
        return;
      }
    } else if (id !== "cloud") {
      next.commands = { ...config.commands, [id]: command === subject.command ? "" : command };
      if (!next.commands[id]) delete next.commands[id];
    }
    next = setModel(next, id, chosen);
    writing.current = true;
    setSaving(true);
    try {
      if (id === "native") {
        const endpoint = await invoke<string>("configure_native_agent", {
          endpoint: endpointInput, key: secret, forget: Boolean(form.forget),
        });
        const same = config.native?.endpoint === endpoint;
        next.native = {
          endpoint, repair: !!form.repair, preferences: !!form.preferences,
          useKey: !form.forget && (!!secret || (same && !!config.native?.useKey)),
          scope: same && config.native?.scope && !form.secret && !form.forget &&
            config.native.preferences === !!form.preferences ? config.native.scope : crypto.randomUUID(),
        };
      }
      if (id === "cloud" && secret) await invoke("save_model_key", { key: secret });
      apply(next);
      if (id !== "native") void scan(next, false);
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

  useEffect(() => {
    const board = root.current?.querySelector(".engine-board");
    const target = panel === "edit"
      ? board?.querySelector<HTMLInputElement>("input")
      : board?.querySelector<HTMLButtonElement>(".engine-choice[aria-pressed=true]")
        ?? board?.querySelector<HTMLButtonElement>(".engine-choice, .engine-board-head button");
    target?.focus({ preventScroll: true });
  }, [panel]);

  useEffect(() => {
    if (searching) root.current?.querySelector<HTMLInputElement>(".engine-model-filter")?.focus();
  }, [searching]);

  useEffect(() => () => { ++detection.current; }, []);

  useEffect(() => {
    if (config.provider === "codex" && !probe.codex) void scan(config, false, true);
  }, []);

  function open(next: "tools" | "models" | "effort", button: HTMLButtonElement) {
    if (writing.current) return;
    trigger.current = button;
    if (panel === next) {
      close(true);
      return;
    }
    go(next);
    if (next === "models" && tool.id === "local" && !model && !probe.local?.models?.length) setSearching(true);
    if (!ranProbe.current && (next === "tools" || (next === "models" && !["native", "codex"].includes(tool.id)))) void scan(config, false);
  }

  function button(id: "tools" | "models" | "effort", label: string, value: string, body: ReactNode) {
    return <button className="engine-key" type="button" aria-label={label} title={value} aria-expanded={panel === id}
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
        if (panel === "setup" || available === false || (item.id === "native" && !config.native) || item.id === "local" && !config.local && !probe.local?.models?.length) {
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
    {button("models", "选择模型", modelLabel(tool, model), <><Box aria-hidden="true" className="engine-model-icon"/><span>{modelLabel(tool, model)}</span></>)}
    {allowed.length > 0 && button("effort", "思考强度", effort ? effortLabels[effort] : "默认强度",
      <><Bars effort={effort} levels={allowed}/><span>{effort ? effortLabels[effort] : "默认"}</span></>)}
    {panel && !disabled && <section key={panel} id={dialogId} role="dialog" aria-label={title} className={`engine-board engine-${panel}`}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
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
          <button type="button" aria-label="模型设置" title="模型设置" onClick={() => go("setup")}><Settings2/></button>
        </>}
        {panel === "models" && <button type="button" aria-label="搜索模型" title="搜索模型" aria-expanded={searching}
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
            onClick={() => apply(setModel(config, tool.id, item))}>
            <span>{modelLabel(tool, item)}</span>
            {tool.id === "codex" && detected?.length && tool.models.includes(item) && !detected.includes(item)
              ? <small className="engine-tail" title="官方型号，本机列表尚未收录">官方</small> : null}
            {item === model && <Check className="engine-row-end engine-tick"/>}
          </button>)}
          {canUseManual && <button className="engine-choice" type="button" onClick={() => apply(setModel(config, tool.id, manualModel))}>
            <Plus/><span>使用 {manualModel}</span>
          </button>}
          <button className="engine-choice engine-secondary" type="button" onClick={() => configure(tool, "models")}><Settings2/>模型设置</button>
        </div>
      </>}
      {panel === "effort" && [undefined, ...allowed].map(level => <button type="button" key={level ?? "default"} data-power={level ?? ""}
        aria-pressed={effort === level} className="engine-choice" onClick={() => apply({
          ...config, efforts: { ...config.efforts, [tool.id]: { ...config.efforts[tool.id], [model]: level ?? "" } },
        })}>
        <Bars effort={level} levels={allowed}/>{level ? effortLabels[level] : "默认"}{effort === level && <Check className="engine-row-end engine-tick"/>}
      </button>)}
      {panel === "edit" && subject && <div className="engine-fields" aria-busy={saving}>
        {subject.custom && field("名称", "name")}
        {subject.id === "native" && <label>API 地址
          <input aria-label="API 地址" placeholder="https://…/v1" autoComplete="off" maxLength={2048}
            disabled={saving} value={form.endpoint ?? ""} onChange={event => setForm({
              ...form, endpoint: event.target.value, secret: "", forget: false, preferences: false, repair: false,
            })}/>
        </label>}
        {!["native","local","cloud"].includes(subject.id) && field("命令或路径", "command", subject.command)}
        {field("模型", "model", modelLabel(subject, ""))}
        {subject.id === "local" && field("本机 Ollama 端口", "port")}
        {subject.id === "cloud" && field("API 密钥", "secret")}
        {subject.id === "native" && <>
          <label>API 密钥
            <span className="native-key">
              <input aria-label="API 密钥" type="password" autoComplete="off" maxLength={2048}
                placeholder={!form.forget && config.native?.useKey && config.native.endpoint === form.endpoint ? "已保存" : "可选"}
                disabled={saving} value={form.secret} onChange={event => setForm({...form, secret:event.target.value, forget:false})}/>
              {config.native?.useKey && config.native.endpoint===form.endpoint && !form.forget &&
                <button type="button" disabled={saving} aria-label="移除密钥" title="移除密钥" onClick={()=>setForm({...form, secret:"", forget:true})}><Trash2/></button>}
            </span>
          </label>
          <button type="button" role="switch" aria-checked={!!form.preferences} disabled={saving}
            onClick={()=>setForm({...form,preferences:!form.preferences})}>发送制作偏好<i/></button>
          <button type="button" role="switch" aria-checked={!!form.repair} disabled={saving}
            onClick={()=>setForm({...form,repair:!form.repair})}>自动修复一次<i/></button>
        </>}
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
