import { acceptTaste, prepareTaste, readTaste, saveTaste } from "./localTaste";
import type { Note } from "./creationIpc";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Activity, Check, ChevronDown, Eye, EyeOff, Languages, Orbit, Palette, RotateCcw, Sparkles, Text, Trash2, Wrench } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { reportFailure } from "@/components/studio/StudioNotice";
import { defaultEngine, normalizeEngine, parseEngineSetting, type EngineConfig } from "./AgentEngine";
import { readSetting } from "./catalog";
import { writePreference } from "./drafts";
import type { NativeSettings } from "./nativeAgent";
import dawn from "./selene/waxing.webp";
import dusk from "./selene/waning.webp";
import orbit from "./selene/orbit.png";
import emblem from "./selene/emblem.png";
import globe from "./selene/globe.webp";
import keyIcon from "./selene/key.webp";
import layers from "./selene/layers.webp";
import "./studio-settings.css";

// Keep decoded artwork available while Agent is mounted. Never instantiate
// the settings form or read configuration just to prepare its images.
export function prepareSettingsArtwork() {
  let disposed = false;
  const images: HTMLImageElement[] = [];
  const idle = requestIdleCallback(async () => {
    // Use the raster exports for the filtered orbit and metallic mark.
    for (const src of [dawn, orbit, emblem, dusk]) {
      if (disposed) return;
      const image = new Image();
      images.push(image);
      image.decoding = "async";
      image.fetchPriority = "low";
      image.src = src;
      // A failed speculative load must not prevent opening or retrying.
      await image.decode().catch(() => undefined);
    }
  }, { timeout: 600 });
  return () => {
    disposed = true;
    cancelIdleCallback(idle);
    images.length = 0;
  };
}

let settingsPresented = false;

export type OpenStudioSettings = (
  selectNative?: boolean,
  current?: EngineConfig,
  applied?: (next: EngineConfig) => void,
) => void;

export type SettingsRequest = {
  selectNative: boolean;
  current?: EngineConfig;
  applied?: (next: EngineConfig) => void;
};

type Preferences = Pick<NativeSettings, "language" | "detail" | "preferences" | "repair">;
const defaults: Preferences = { language: "auto", detail: "auto", preferences: false, repair: false };
type Form = Preferences & { endpoint: string; model: string; key: string; forget: boolean };
type Status = { kind: "error"; message: string; field?: "model" } | { kind: "tested"; models: string[] };

function modelProblem(model: string): string | undefined {
  if (new TextEncoder().encode(model).length > 160) return "模型 ID 不能超过 160 字节。";
  if (model.startsWith("-") || /[\p{Cc}]/u.test(model)) return "模型 ID 不能以减号开头或含控制字符。";
}

function fields(config?: EngineConfig): Form {
  return {
    endpoint: config?.native?.endpoint ?? "",
    model: config?.models.native ?? "",
    key: "",
    forget: false,
    language: config?.native?.language ?? "auto",
    detail: config?.native?.detail ?? "auto",
    repair: !!config?.native?.repair,
    preferences: !!config?.native?.preferences,
    ...readTaste().options,
  };
}

function Choices<T extends string>({ name, values, value, select }: {
  name: string; values: [T, string][]; value: T; select: (option: T) => void;
}) {
  return <div className="pills" role="radiogroup" aria-label={name}>
    {values.map(([id, label]) => <label key={id}>
      <input type="radio" name={name} checked={value === id} onChange={() => select(id)} />{label}
    </label>)}
  </div>;
}

export function StudioSettings({ request, dismiss }: { request: SettingsRequest; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [firstVisit, setFirstVisit] = useState(() => !settingsPresented);
  const id = useId();
  const [personal, setPersonal] = useState(false);
  const [reveal, setReveal] = useState(false);
  const [menu, setMenu] = useState<"address" | "models" | "filter">();
  const [highlight, setHighlight] = useState(-1);
  const [point, setPoint] = useState(0);
  const [showResult, setShowResult] = useState(false);
  const modelInput = useRef<HTMLInputElement>(null);
  const [config, setConfig] = useState(request.current);
  const [taste,setTaste]=useState(readTaste)
  const [form, setForm] = useState(() => fields(request.current));
  const [status, setStatus] = useState<Status>();
  const [busy, setBusy] = useState<"testing" | "saving">();
  const action = useRef<"testing" | "saving" | undefined>(undefined);
  const active = useRef(false);
  const same = !!config?.native && config.native.endpoint === form.endpoint.trim();
  const savedKey = !!config?.native?.useKey && same;
  const models = status?.kind === "tested" ? status.models : [];
  const selected = form.model.trim();
  const choices = menu === "filter" ? models.filter(item => item.toLowerCase().includes(selected.toLowerCase())) : models;
  const expanded = (menu === "models" || menu === "filter") && choices.length > 0;
  const blocked = !config || !!busy;

  useEffect(() => {
    if (!reveal) return;
    const hide = () => setReveal(false);
    const timer = window.setTimeout(hide, 5000);
    window.addEventListener("blur", hide);
    document.addEventListener("visibilitychange", hide);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("blur", hide);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [reveal]);

  useEffect(() => {
    setShowResult(!!status);
    if (status?.kind !== "tested") return;
    const timer = window.setTimeout(() => setShowResult(false), 3000);
    return () => window.clearTimeout(timer);
  }, [status]);

  function closeSettings() {
    const node = dialog.current;
    if (!node || node.inert || action.current === "saving") return;
    node.inert = true;
    const exit = node.getAnimations().find(a => a instanceof CSSAnimation && a.animationName === "settings-dismiss");
    if (!exit) return dismiss();
    // A live reduced-motion change can cancel the exit.
    const finish = () => { if (dialog.current === node) dismiss(); };
    void exit.finished.then(finish, finish);
  }

  function switchTab(next: boolean) {
    setFirstVisit(false);
    setMenu(undefined);
    setPersonal(next);
    if (status?.kind === "tested") setShowResult(false);
    setPoint(next ? 2 : 0);
    setReveal(false);
  }

  function changeAddress(endpoint: string) {
    setMenu(undefined);
    setReveal(false);
    if (endpoint === form.endpoint) return;
    const old = endpoint.trim() === config?.native?.endpoint ? config.native : undefined;
    patch({ endpoint, key: "", forget: false, preferences: !!old?.preferences, repair: !!old?.repair }, true);
  }

  function chooseModel(model: string) {
    patch({ model });
    setMenu(undefined);
    modelInput.current?.focus();
  }

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    settingsPresented = true;
    return () => node.close();
  }, []);

  useEffect(() => {
    let alive = true;
    active.current = true;
    if (!request.current) {
      void readSetting("agent").then(value => {
        if (!alive) return;
        const current = parseEngineSetting(value);
        if (!current) setStatus({ kind: "error", message: "配置已损坏，请重新填写并保存。" });
        setConfig(current ?? defaultEngine);
        setForm(fields(current));
      }).catch(() => {
        if (alive) setStatus({ kind: "error", message: "无法读取现有设置，未覆盖原配置。" });
      });
    }
    return () => { alive = false; active.current = false; };
  }, [request]);

  function patch(next: Partial<Form>, connectionChanged = false) {
    setForm(current => ({ ...current, ...next }));
    if (connectionChanged || status?.kind === "error") setStatus(undefined);
  }

  async function testConnection() {
    if (!config || action.current || !form.endpoint.trim()) return;
    setReveal(false);
    setMenu(undefined);
    action.current = "testing";
    setBusy("testing");
    setStatus(undefined);
    try {
      const ids = await invoke<string[]>("test_native_agent_connection", {
        endpoint: form.endpoint.trim(), key: form.key.trim(),
        useSavedKey: savedKey && !form.forget && !form.key.trim(),
      });
      if (active.current) setStatus({ kind: "tested", models: ids });
    } catch (error) {
      if (active.current) setStatus({ kind: "error", message: String(error) });
    } finally {
      action.current = undefined;
      if (active.current) setBusy(undefined);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!config || action.current) return;
    const { language, detail, preferences, repair } = form;
    const next = { ...taste, options: { language, detail, preferences, repair } };
    const preferencesOnly = personal && (!form.endpoint.trim() || !selected || !isTauri());
    if (!preferencesOnly && (!form.endpoint.trim() || !selected)) return;
    const invalid = !preferencesOnly && modelProblem(selected);
    if (invalid) {
      switchTab(false);
      setStatus({ kind: "error", message: invalid, field: "model" });
      return;
    }
    setReveal(false);
    action.current = "saving";
    setBusy("saving");
    setStatus(undefined);
    try {
      if (preferencesOnly) {
        await saveTaste(next);
        dismiss();
        return;
      }
      const key = form.key.trim();
      const credential = form.forget ? { action: "remove" }
        : key ? { action: "replace", key } : { action: "keep" };
      const result = await writePreference(() => invoke<{ config: unknown; cleanupWarning: string | null; personal: Note }>("configure_native_agent", {
        settings: {
          endpoint: form.endpoint.trim(), model: selected, selectNative: request.selectNative, credential,
          personal: prepareTaste(next),
          preferences: form.preferences,
          repair: form.repair,
          language: form.language,
          detail: form.detail,
        },
      }));
      acceptTaste(result.personal);
      request.applied?.(normalizeEngine(result.config));
      dismiss();
      if (result.cleanupWarning) reportFailure("原密钥清理失败", result.cleanupWarning);
    } catch (error) {
      if (active.current) setStatus({ kind: "error", message: String(error) });
    } finally {
      action.current = undefined;
      if (active.current) setBusy(undefined);
    }
  }

  // Sample the near side of the same cubic as selene/orbit.svg, in its 1000-unit viewBox.
  const t = (point + 1) / 4, u = 1 - t;
  const x = 125*u**3 + 309*u*u*t + 2664*u*t*t + 875*t**3;
  const y = 473*u**3 + 1752*u*u*t + 1074*u*t*t + 243*t**3;
  const keyAction = form.forget ? "撤销移除" : "移除密钥";
  const revealAction = reveal ? "隐藏密钥" : "显示刚输入的密钥";
  return (
    <dialog ref={dialog} className={personal ? "studio-settings-page personal" : "studio-settings-page"} aria-label="设置"
      data-first-visit={firstVisit || undefined}
      onCancel={event => {
        event.preventDefault();
        if (expanded || menu === "address") setMenu(undefined);
        else if (reveal) setReveal(false);
        else closeSettings();
      }}
      onPointerDown={event => {
        if (!(event.target as Element).closest(".field")) setMenu(undefined);
        if (!(event.target as Element).closest(".secret")) setReveal(false);
      }}>
      <header data-tauri-drag-region>
        <button type="button" className="settings-close" aria-label="返回" title="返回" disabled={busy === "saving"} onClick={closeSettings}>
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path pathLength="1" d="M5.5 5.5 18.5 18.5" />
            <path pathLength="1" d="M18.5 5.5 5.5 18.5" />
          </svg>
        </button>
      </header>
      <div className="art" aria-hidden="true">
        <div className="world">
          <img src={dawn} decoding="async" className="dawn" alt="" />
          <img src={dusk} decoding="async" className="dusk" alt="" />
          <div className="orbits">
            <img src={orbit} decoding="async" className="trace" alt="" />
            <div className="satellite"><i style={{ left: x / 10 + "%", top: y / 10 + "%" }} /></div>
          </div>
        </div>
      </div>
      <div className="editor">
        <div className="identity"><img src={emblem} className="emblem" alt="" /><h1>veloragent</h1></div>
        <div className="tabs" role="tablist" aria-label="设置分类" onKeyDown={event => {
          if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
          event.preventDefault();
          event.currentTarget.querySelector<HTMLButtonElement>('[aria-selected="false"]')?.focus();
          switchTab(!personal);
        }}>
          <button role="tab" aria-selected={!personal} aria-controls={id + "-connection"} tabIndex={personal ? -1 : 0} onClick={() => switchTab(false)}>
            <span data-icon><Orbit size={17} /></span>模型连接
          </button>
          <button role="tab" aria-selected={personal} aria-controls={id + "-preferences"} tabIndex={personal ? 0 : -1} onClick={() => switchTab(true)}>
            <span data-icon><Sparkles size={17} /></span>创作偏好
          </button>
          <span className="orbit" />
        </div>
        <form className="studio-settings-form" noValidate autoComplete="off" aria-busy={!!busy} onSubmit={save}
          onPointerLeave={event => {
            for (const panel of event.currentTarget.querySelectorAll("section")) {
              panel.style.removeProperty("--mx");
              panel.style.removeProperty("--my");
            }
          }}
          onPointerMove={event => {
            const panel = (event.target as Element).closest("section");
            if (!panel || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
            const rect = panel.getBoundingClientRect();
            panel.style.setProperty("--mx", event.clientX - rect.left + "px");
            panel.style.setProperty("--my", event.clientY - rect.top + "px");
          }}>
          <fieldset disabled={blocked}>
            <section role="tabpanel" aria-label="模型连接" id={id + "-connection"} hidden={personal}>
              <div className="line" onFocus={() => setPoint(0)} onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setMenu(undefined);
              }}>
                <label htmlFor={id + "-url"}><img src={globe} alt="" />API URL</label>
                <div className="field">
                  <input id={id + "-url"} type="url" aria-label="API 地址" name="endpoint" required spellCheck={false} autoComplete="off" maxLength={2048}
                    placeholder="https://api.openai.com/v1" value={form.endpoint} onChange={event => changeAddress(event.target.value)} />
                  <button type="button" className="icon" title="常用地址" aria-label="常用地址" aria-expanded={menu === "address"}
                    onClick={() => setMenu(menu === "address" ? undefined : "address")}><ChevronDown size={17} /></button>
                  {menu === "address" && <div className="menu">
                    <button type="button" onClick={() => changeAddress("https://api.openai.com/v1")}>OpenAI<small>api.openai.com/v1</small></button>
                    <button type="button" onClick={() => changeAddress("http://127.0.0.1:8000/v1")}>本机服务<small>127.0.0.1:8000/v1</small></button>
                  </div>}
                </div>
              </div>
              <div className="line secret" onFocus={() => setPoint(1)} onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setReveal(false);
              }}>
                <label htmlFor={id + "-key"}><img src={keyIcon} alt="" />API Key</label>
                <div className="field">
                  <input id={id + "-key"} type={reveal ? "text" : "password"} aria-label="API 密钥" name="key" spellCheck={false} autoComplete="new-password" maxLength={2048}
                    placeholder={form.forget ? "保存后移除" : savedKey ? "已保存，留空不变" : "服务未设密钥可留空"} value={form.key}
                    onChange={event => { setReveal(false); patch({ key: event.target.value, forget: false }, true); }} />
                  {savedKey && !form.key && <button type="button" className="icon" aria-label={keyAction} title={keyAction}
                    onClick={() => patch({ forget: !form.forget }, true)}>{form.forget ? <RotateCcw size={16} /> : <Trash2 size={16} />}</button>}
                  <button type="button" className="icon" aria-label={revealAction} title={reveal ? revealAction : "显示 5 秒"} disabled={!form.key}
                    onClick={() => setReveal(!reveal)}>{reveal ? <EyeOff size={17} /> : <Eye size={17} />}</button>
                </div>
              </div>
              <div className="line" onFocus={() => setPoint(2)} onBlur={event => {
                if (!event.currentTarget.contains(event.relatedTarget)) setMenu(undefined);
              }}>
                <label htmlFor={id + "-model"}><img src={layers} alt="" />模型</label>
                <div className="field">
                  <input ref={modelInput} id={id + "-model"} name="model" role="combobox" aria-autocomplete="list" required
                    aria-expanded={expanded} aria-controls={expanded ? id + "-models" : undefined}
                    aria-activedescendant={expanded && highlight >= 0 ? id + "-option-" + highlight : undefined}
                    aria-invalid={status?.kind === "error" && status.field === "model" || undefined}
                    placeholder="输入模型 ID，或测试连接后选择" value={form.model} maxLength={512} spellCheck={false} autoComplete="off"
                    onChange={event => { patch({ model: event.target.value }); setMenu("filter"); setHighlight(-1); }}
                    onKeyDown={event => {
                      if (event.nativeEvent.isComposing || !choices.length) return;
                      if (event.key === "Enter" && expanded && highlight >= 0) {
                        event.preventDefault();
                        chooseModel(choices[highlight]);
                      }
                      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                      event.preventDefault();
                      if (!expanded) setMenu("models");
                      const next = event.key === "ArrowDown" ? (highlight + 1) % choices.length : highlight <= 0 ? choices.length - 1 : highlight - 1;
                      setHighlight(next);
                      requestAnimationFrame(() => document.getElementById(id + "-option-" + next)?.scrollIntoView({ block: "nearest" }));
                    }} />
                  <button type="button" className="icon" aria-label="选择模型" title={models.length ? "选择模型" : "请先测试连接"}
                    aria-expanded={expanded} disabled={!models.length} onClick={() => {
                      setHighlight(-1); setMenu(expanded ? undefined : "models"); modelInput.current?.focus();
                    }}><ChevronDown size={17} /></button>
                  {expanded && <div className="menu above" id={id + "-models"} role="listbox" aria-label="可用模型" onMouseDown={event => event.preventDefault()}>
                    {choices.map((entry, i) => <div key={entry} id={id + "-option-" + i} role="option" aria-selected={i === highlight}
                      onPointerMove={() => setHighlight(i)} onClick={() => chooseModel(entry)}>{entry}{entry === selected && <Check size={15} />}</div>)}
                  </div>}
                </div>
              </div>
            </section>
            <section role="tabpanel" aria-label="创作偏好" id={id + "-preferences"} hidden={!personal}>
              <div className="pair" onFocus={() => setPoint(0)}>
                <span><span data-icon><Languages size={17} /></span>回复语言</span>
                <Choices<Preferences["language"]> name="回复语言" value={form.language} select={language => patch({ language })}
                  values={[["auto", "自动"], ["zh", "中文"], ["en", "English"]]} />
              </div>
              <div className="pair" onFocus={() => setPoint(1)}>
                <span><span data-icon><Text size={17} /></span>回答详略</span>
                <Choices<Preferences["detail"]> name="回答详略" value={form.detail} select={detail => patch({ detail })}
                  values={[["brief", "精简"], ["auto", "自动"], ["long", "详细"]]} />
              </div>
              <div className="switches" onFocus={() => setPoint(2)}>
                <label title="把制作偏好随创作要求发送给当前服务"><span data-icon><Palette size={17} /></span>发送制作偏好
                  <input type="checkbox" role="switch" checked={form.preferences} onChange={event => patch({ preferences: event.target.checked })} />
                </label>
                <label title="作品预览失败时，允许模型再修复一次"><span data-icon><Wrench size={17} /></span>自动修复一次
                  <input type="checkbox" role="switch" checked={form.repair} onChange={event => patch({ repair: event.target.checked })} />
                </label>
              </div>
              <div className="switches">
                <label><span data-icon><Sparkles size={17}/></span>自动总结偏好
                  <input type="checkbox" role="switch" checked={taste.auto} onChange={e=>setTaste({...taste,auto:e.target.checked})}/>
                </label>
              </div>
              <label className="taste-text">自定义指令
                <textarea rows={3} value={taste.custom} onChange={e=>setTaste({...taste,custom:e.target.value})}/>
              </label>
            </section>
          </fieldset>
          <footer>
            {personal ? <button type="button" className="flat" disabled={blocked} onClick={() => {patch(defaults);setTaste({...taste,auto:false,custom:""})}}><RotateCcw size={17} />恢复默认</button> :
              <button type="button" className="flat" title="只读取模型列表，不发送对话" disabled={blocked || !form.endpoint.trim()} onClick={testConnection}>
                <Activity size={17} />{busy === "testing" ? "检测中…" : "测试连接"}
              </button>}
            <div className="row">
              <button type="button" disabled={busy === "saving"} onClick={dismiss}>取消</button>
              <button type="submit" className="save" disabled={blocked || (!personal && (!form.endpoint.trim() || !selected))}>
                <Check size={17} />{busy === "saving" ? "保存中…" : "保存设置"}
              </button>
            </div>
          </footer>
        </form>
      </div>
      {status && showResult && <output role={status.kind === "error" ? "alert" : "status"} className="studio-settings-result" data-error={status.kind === "error" || undefined}>
        {status.kind === "error" ? status.message : selected && !models.includes(selected)
          ? "连接成功，列表中未找到所填模型" : models.length ? "连接成功" : "连接成功，未返回模型"}
      </output>}
    </dialog>
  );
}
