import {referenceFromFile, type Reference} from "./reference";
import {reportFailure} from "@/components/studio/StudioNotice";
import {ReplayModel, type EngineConfig, type EngineCatalog} from "./AgentEngine";
import {methodsFor} from "./createSession";
﻿import { ChevronLeft, ChevronRight, ArrowUpRight, ArrowUp, Plus, Pencil, RotateCcw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ThoughtChain, ThoughtChainItem, ThoughtChainStep } from "@/components/ui/components-ai-thought-chain";

export type ProgressStep = "read" | "reference" | "work" | "direction" | "output" | "draft" | "style" | "layout" | "interaction" | "check" | "refine" | "recheck" | "pack"
  | "observe" | "critique" | "polish" | "replay";

export type TurnResult =
  | { state: "answered"; answer: string }
  | { state: "running" | "stopped" | "interrupted" }
  | { state: "failed"; candidateIssue?: string }
  | { state: "ready"; versionId: string; number: number; summary: string; unverified?: true };
type ReplaySettings={latest:boolean;method:string;editing:boolean;config:EngineConfig;catalog:EngineCatalog};
export type ReplayOptions = {files:Reference[];engine?:EngineConfig;method?:string};
export type AgentTurn = {
  previous?: string|null;
  details?: Partial<Record<ProgressStep,string[]>>;
  requests?: {step:string; frames:number; input:number|null; cached:number|null; output:number|null; estimate:number|null; billed:number|null}[];
  id: string;
  brief: string;
  input?: {
    version?: number;
    versionId?: string;
    files?: Reference[];
    frames: number;
    annotated: boolean;
    annotations?: { x: number; y: number; text: string }[];
    nativeScope?: string;
  };
  direction?: string;
  steps?: readonly ProgressStep[];
  phase?: "read" | "work" | "pack";
  result: TurnResult;
};
export type LiveTurn = {
  details?: AgentTurn["details"];
  chars?: number;
  id: string;
  steps: readonly ProgressStep[];
  direction?: string;
  answer?: string;
  stopping?: boolean;
  draftReceivedAt?: number;
};

export function draftMetadata(source: string) {
  const template = document.createElement("template");
  const headEnd = source.search(/<\/head\s*>/i);
  template.innerHTML = headEnd < 0 ? source : source.slice(0, headEnd);
  return {
    name: template.content.querySelector("title")?.textContent?.trim().slice(0, 120) ?? "",
    summary: template.content.querySelector<HTMLMetaElement>('meta[name="studio-change"]')?.content.trim().slice(0, 240) ?? "",
  };
}

const sweepWidth = 48;
const sweepSpeed = 90;
const sweepPause = 1000;

function StepTitle({ text, active }: { text: string; active: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!active || !node) return;
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    let measuredWidth = 0;

    function update() {
      if (!node) return;
      const width = reducedMotion.matches ? 0 : node.getBoundingClientRect().width;
      if (width === measuredWidth) return;
      measuredWidth = width;
      animation?.cancel();
      if (!width) return;
      const travel = 1000 * (width + sweepWidth) / sweepSpeed;
      const duration = travel + sweepPause;
      animation = node.animate([
        { backgroundPositionX: `-${sweepWidth}px`, offset: 0 },
        { backgroundPositionX: `${width}px`, offset: travel / duration },
        { backgroundPositionX: `${width}px`, offset: 1 },
      ], { duration, easing: "linear", iterations: Infinity });
    }

    update();
    const resize = new ResizeObserver(update);
    resize.observe(node);
    reducedMotion.addEventListener("change", update);
    return () => {
      resize.disconnect();
      reducedMotion.removeEventListener("change", update);
      animation?.cancel();
    };
  }, [active, text]);

  return <span ref={ref} className={active ? "flow-text on" : "flow-text"}>{text}</span>;
}

function useReceivedCharacters(target: number) {
  const [shown, setShown] = useState(0);
  const current = useRef(0);
  useLayoutEffect(() => {
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const start = performance.now();
    const from = current.current;
    let frame = 0;
    function tick() {
      const t = motion.matches || target <= from ? 1 : Math.min(1, (performance.now() - start) / 300);
      current.current = target - Math.round((target - from) * (1 - t) ** 3);
      setShown(current.current);
      if (current.current < target) frame = requestAnimationFrame(tick);
    }
    tick();
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return shown;
}

const graphemes = new Intl.Segmenter();

function StreamingDescription({ text }: { text: string }) {
  const [visible, setVisible] = useState("");
  useLayoutEffect(() => {
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    if (motion.matches) {
      setVisible(text);
      return;
    }

    const offsets = Array.from(graphemes.segment(text), part => part.index);
    const msPerCharacter = Math.min(36, 2200 / offsets.length);
    const start = performance.now();
    let frame = 0;
    function stop() {
      cancelAnimationFrame(frame);
      motion.removeEventListener("change", reveal);
    }
    function reveal() {
      const count = 1 + Math.floor((performance.now() - start) / msPerCharacter);
      if (motion.matches || count >= offsets.length) {
        stop();
        setVisible(text);
        return;
      }
      setVisible(text.slice(0, offsets[count]));
      frame = requestAnimationFrame(reveal);
    }
    motion.addEventListener("change", reveal);
    reveal();
    return stop;
  }, [text]);
  return visible;
}

function StepWait({ step, receivedAt }: { step: ProgressStep; receivedAt?: number }) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const start = receivedAt ?? performance.now();
    const update = () => setSeconds(Math.max(0, Math.floor((performance.now() - start) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [receivedAt]);
  if (receivedAt === undefined && seconds < 10) return null;
  const minutes = Math.floor(seconds / 60);
  const time = minutes ? `${minutes} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
  const waiting = step === "direction" ? "方向已收到，等待草稿内容" : step === "work" ? "等待首段内容" : "当前阶段";
  const text = receivedAt !== undefined
    ? seconds < 2 ? "刚收到草稿内容" : `距上次收到草稿内容 · ${time}`
    : `${waiting} · ${time}`;
  return <p className="agent-step-wait" aria-live="off" data-draft-received={receivedAt}>{text}</p>;
}

const recordKeeping = [
  /记账|账本|日记本|手账|打卡|记录(?:本|器|工具)/,
  /(?:每天|每日|长期|持续|跨天|按天|每周).{0,16}(?:记录|追踪|保存)/,
  /(?:重开|下次打开|重新打开|明天打开|刷新后|关闭后|本地|持久化).{0,16}(?:保留|保存|恢复|还在|记录|数据)/,
  /(?:保存|保留|记住).{0,10}(?:数据|记录|进度)/,
  /\b(?:habit tracker|expense tracker|daily journal|persistent storage)\b/i,
];

function turnSteps(turn: AgentTurn, live?: LiveTurn): readonly ProgressStep[] {
  if (live) return live.steps;
  if (turn.steps?.length) return turn.steps;
  if (turn.phase === "pack") return ["read", "work", "pack"];
  if (turn.phase === "work") return ["read", "work"];
  return ["read"];
}

// Older turns were recorded in chronological order. New turns preserve their
// exact predecessor, including null when replaying the first request.
export function conversationPath(turns:AgentTurn[], selected?:string){
  const parents=new Map<string,string|null>();
  const children=new Map<string|null,AgentTurn[]>();
  const byId=new Map<string,AgentTurn>();
  for(const [index,t] of turns.entries()){
    if(byId.has(t.id))continue;
    const parent=t.previous===null ? null : t.previous && byId.has(t.previous) ? t.previous : turns[index-1]?.id??null;
    parents.set(t.id,parent);
    byId.set(t.id,t);
    const siblings=children.get(parent)??[];
    siblings.push(t);
    children.set(parent,siblings);
  }
  function tail(turn:AgentTurn){
    let next=children.get(turn.id)?.at(-1);
    while(next){turn=next;next=children.get(turn.id)?.at(-1)}
    return turn;
  }
  const path:AgentTurn[]=[];
  let node=(selected && byId.get(selected))||turns.at(-1);
  while(node){
    path.push(node);
    const id=parents.get(node.id);
    if(!id)break;
    node=byId.get(id)!;
  }
  return {path:path.reverse(),parents,children,tail};
}

function ReplayMessage({text, resend, disabled, initial, settings}: {settings:ReplaySettings; initial:Reference[]; text:string; resend:(text:string, options:ReplayOptions)=>void; disabled:boolean}) {
  const [value,setValue]=useState<string>();
  const editing=value!==undefined;
  const [engine,setEngine]=useState(settings.config);
  const [mode,setMode]=useState(settings.method);
  const modes=methodsFor(engine.provider,settings.editing);
  const selectedMode=modes.find(item=>item===mode)??modes[0];
  const [files,setFiles]=useState(initial);
  const [loading,setLoading]=useState(false);
  const picker=useRef<HTMLInputElement>(null);
  const load=useRef<AbortController|undefined>(undefined);
  useLayoutEffect(()=>()=>load.current?.abort(),[]);
  const replacing=useRef<number|undefined>(undefined);
  function pick(index?:number){replacing.current=index;picker.current?.click()}
  async function attach(items:File[]){
    if(!items.length)return;
    const at=replacing.current;
    load.current?.abort();
    const controller=new AbortController();
    load.current=controller;
    setLoading(true);
    try{
      const added=await Promise.all(items.map(file=>referenceFromFile(file,controller.signal)));
      controller.signal.throwIfAborted();
      setFiles(old=>at===undefined?[...old,...added]:[...old.slice(0,at),...added,...old.slice(at+1)]);
    }catch(e){if(!controller.signal.aborted)reportFailure("附件读取失败",e)}
    finally{if(load.current===controller)setLoading(false)}
  }
  const pen=useRef<HTMLButtonElement>(null);
  const field=useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(()=>{
    if(!editing)return;
    field.current?.focus({preventScroll:true});
    field.current?.select();
    field.current?.closest("form")?.scrollIntoView({block:"nearest"});
  },[editing]);
  function cancel(){
    load.current?.abort();
    setLoading(false);
    setValue(undefined);
    requestAnimationFrame(()=>pen.current?.focus({preventScroll:true}));
  }
  if(value===undefined)return <div className="agent-last-message">
    <button type="button" className="agent-icon agent-rewrite" title="直接重发" aria-label="直接重发"
      disabled={disabled} onClick={()=>resend(text,{files:initial})}><RotateCcw size={14}/></button>
    <button type="button" ref={pen} className="agent-icon agent-rewrite" title="编辑消息" aria-label={settings.latest?"编辑上一条消息":"编辑这条消息"}
      disabled={disabled} onClick={()=>{setEngine(settings.config);setMode(settings.method);setFiles(initial);setValue(text)}}><Pencil size={14}/></button>
    <p className="agent-message" data-studio-content="user">{text}</p>
  </div>;
  return <form className="agent-rewrite-form" onSubmit={e=>{
    e.preventDefault();
    if(!disabled && !loading && value.trim())resend(value,{files,engine,method:selectedMode});
  }}>
    <input ref={picker} hidden type="file" multiple aria-label="选择重发附件" onChange={e=>{
      const items=Array.from(e.target.files??[]);e.target.value="";void attach(items)
    }}/>
    {files.map((file,i)=><div className="replay-file" key={i}>
      <button type="button" disabled={loading} title={file.label} aria-label={"替换 "+file.label} onClick={()=>pick(i)}>{file.label}</button>
      <button type="button" className="agent-icon" disabled={loading} aria-label={"移除 "+file.label} onClick={()=>setFiles(files.filter((_,j)=>j!==i))}><X size={13}/></button>
    </div>)}
    <textarea ref={field} rows={2} aria-label={settings.latest?"修改上一条消息":"修改这条消息"} value={value}
      onChange={e=>setValue(e.target.value)} onKeyDown={e=>{
        if(e.nativeEvent.isComposing || e.nativeEvent.keyCode===229)return;
        if(e.key==="Escape"){e.preventDefault();e.stopPropagation();cancel()}
        if(e.key==="Enter" && !e.shiftKey){e.preventDefault();if(!e.repeat)e.currentTarget.form?.requestSubmit()}
      }}/>
    <ReplayModel config={engine} catalog={settings.catalog} change={setEngine}/>
    <div className="replay-actions">
      {modes.length>1 && <select className="replay-method" aria-label="重发创作方式" value={selectedMode} onChange={e=>setMode(e.target.value)}>
        {modes.map(item=><option key={item}>{item}</option>)}
      </select>}
      <button type="button" className="agent-icon" disabled={loading} title="添加附件" aria-label="添加重发附件" onClick={()=>pick()}><Plus size={16}/></button>
      <button type="button" className="agent-icon" aria-label="取消修改" title="取消修改" onClick={cancel}><X size={16}/></button>
      <button type="submit" className="agent-icon agent-submit" data-studio-accent disabled={disabled || loading || !value.trim()}
        aria-label="重新发送" title="重新发送"><ArrowUp size={16}/></button>
    </div>
  </form>;
}

export function AgentExchange({ turn, live, versions, activeId, displayedId, previewState, disabled, select, resend, settings, siblings, switchBranch }: {
  siblings: AgentTurn[];
  switchBranch:(turn:AgentTurn)=>void;
  settings:ReplaySettings;
  resend?: (text:string, options:ReplayOptions)=>void;
  turn: AgentTurn;
  live?: LiveTurn;
  versions: readonly { id: string; number: number }[];
  activeId?: string;
  displayedId?: string;
  previewState?: "loading" | "failed" | "ready";
  disabled: boolean;
  select: (index: number) => void;
}) {
  const { result, input } = turn;
  const position=siblings.indexOf(turn);
  const ready = result.state === "ready";
  const running = result.state === "running";
  const stopped = result.state === "stopped" || result.state === "interrupted";
  const selected = ready && activeId === result.versionId;
  const previewFailed = selected && previewState === "failed";
  const previewLoading = selected && previewState === "loading";
  const previewReady = selected && previewState === "ready";
  const unverified = ready && result.unverified;
  const showStorageLimit = (running || ready) && !live?.answer && !live?.stopping &&
    recordKeeping.some(pattern => pattern.test(turn.brief) || input?.annotations?.some(note => pattern.test(note.text)));
  const candidateIssue = result.state === "failed" ? result.candidateIssue : undefined;
  const versionIndex = ready ? versions.findIndex((version) => version.id === result.versionId) : -1;
  const history = turnSteps(turn, live);
  const steps = ready && history.at(-1) !== "pack" ? [...history, "pack" as const] : history;
  const current = steps.at(-1);
  const status = stopped || live?.stopping ? "stopped" : previewFailed || result.state === "failed" ? "failed"
    : running || previewLoading ? "active" : unverified ? "unverified" : "done";
  const receiving = running && status === "active" && !!live?.chars && ["draft","layout","style","interaction"].includes(current ?? "");
  const count = useReceivedCharacters(receiving ? live!.chars! : 0);
  const counter = receiving && <span className="thought-count" aria-live="off">{count.toLocaleString("zh-CN")} 字符</span>;
  const titles: Record<ProgressStep, string> = {
    read: input?.version ? "读取草稿" : "整理需求",
    reference: "查看参考",
    work: result.state === "answered" && current === "work" ? "回答问题"
      : input?.version ? "构思本次修改" : "构思设计",
    direction: "提炼设计方向",
    output: live?.answer || result.state === "answered" ? "形成答复" : "方案成形",
    draft: "草稿开始成形",
    style: "编排视觉样式",
    layout: "搭建画面布局",
    interaction: "加入交互",
    check: "检查草稿",
    refine: "调整草稿",
    observe: "体验作品",
    critique: "审视画面",
    polish: "艺术精修",
    replay: "回看新稿",
    recheck: "复查草稿",
    pack: ready && !previewLoading
      ? `${versionIndex >= 0 ? "草稿 v" : "已生成 v"}${result.number}`
      : "载入草稿预览",
  };
  const descriptions: Record<ProgressStep, string> = {
    read: input?.version ? `基于草稿 v${input.version} 处理本次要求` : "已收到本次制作要求",
    reference: "读取本次选用的参考",
    work: input?.version ? "梳理要调整的部分" : "梳理布局与交互方向",
    direction: live?.direction ?? turn.direction ?? "",
    output: live?.answer || result.state === "answered" ? "按本次要求组织答复" : "生成本轮内容",
    draft: "已收到首段草稿内容",
    style: "已收到部分页面样式",
    layout: "已收到页面布局内容",
    interaction: "已收到部分交互内容",
    check: current === "check" && candidateIssue ? candidateIssue : "检查布局与交互是否可用",
    refine: "处理检查发现的问题",
    observe: "在独立画布体验原稿",
    critique: "结合实拍与操作反馈判断改动",
    polish: "保留原稿，制作新版本",
    replay: "检查新版本并重放体验",
    recheck: candidateIssue ?? "再次确认布局与交互",
    pack: previewFailed ? "预览失败" : previewLoading || !ready ? "准备可操作的画布" :
      unverified ? "主交互尚未验证，可在草稿中试用" : "已生成草稿",
  };

  return (
    <article className="agent-exchange">
      {resend ? <ReplayMessage settings={settings} initial={input?.files??[]} text={turn.brief} resend={resend} disabled={disabled}/> :
        <p className="agent-message" data-studio-content="user">{turn.brief}</p>}
      {siblings.length>1 && <div className="turn-branches" role="group" aria-label="消息分支">
        <button className="agent-icon" type="button" title="上一分支" aria-label="上一分支" disabled={disabled||position<=0}
          onClick={()=>switchBranch(siblings[position-1])}><ChevronLeft size={15}/></button>
        <span>{position+1} / {siblings.length}</span>
        <button className="agent-icon" type="button" title="下一分支" aria-label="下一分支" disabled={disabled||position>=siblings.length-1}
          onClick={()=>switchBranch(siblings[position+1])}><ChevronRight size={15}/></button>
      </div>}
      <ThoughtChain>
        {steps.map((step) => {
          const active = step === current && status === "active";
          const details = step === current && candidateIssue ? candidateIssue : descriptions[step];
          const updates = (live?.details ?? turn.details)?.[step] ?? [];
          const rows = details && (!updates.length || step === "work") ? [details, ...updates] : updates;
          return (
            <ThoughtChainStep
              key={step}
              title={<StepTitle text={titles[step]} active={active} />}
              status={step === current ? status : "done"}
              expanded={active || (step === current && (previewFailed || !!candidateIssue || !!unverified))}
              statusLabel={step === "pack" ? (
                previewFailed ? "预览失败" : previewLoading ? "正在加载预览" :
                  unverified ? "主交互尚未验证" : undefined
              ) : undefined}
              action={step === "pack" && ready && !previewLoading && versionIndex >= 0 && (
                <button
                  type="button"
                  className="agent-conversation-draft"
                  disabled={disabled}
                  title={`预览草稿 v${result.number}`}
                  aria-label={`预览草稿 v${result.number}`}
                  aria-pressed={previewReady}
                  data-displayed={displayedId === result.versionId || undefined}
                  onClick={() => select(versionIndex)}
                >
                  <ArrowUpRight size={15} aria-hidden="true" />
                </button>
              )}
            >
              {rows.map((label,i)=>{
                const latest = active && running && i === rows.length - 1;
                return <ThoughtChainItem key={i}>
                  <span data-studio-content={step === "direction" ? "assistant" : undefined}>
                    {latest ? <StreamingDescription text={label}/> : label}
                  </span>
                  {latest && counter}
                </ThoughtChainItem>;
              })}
              {active && running && !live?.answer && !live?.chars && <StepWait step={step} receivedAt={live?.draftReceivedAt} />}
              {step === "read" && Boolean(input?.frames) && <ThoughtChainItem>{input?.frames} 张参考图</ThoughtChainItem>}
              {step === "read" && (input?.annotations?.length ? input.annotations.map((note, i) => (
                <ThoughtChainItem key={i}><span data-studio-content="user">{i + 1}. {note.text}</span></ThoughtChainItem>
              )) : input?.annotated && <ThoughtChainItem>定位画布标注</ThoughtChainItem>)}
            </ThoughtChainStep>
          );
        })}
      </ThoughtChain>
      {showStorageLimit && <p className="agent-result" role="status">本稿暂不跨天保存记录</p>}
      {!!turn.requests?.length && <details className="agent-result">
        <summary>本轮请求 · {turn.requests.length}</summary>
        {turn.requests.map((call,i) => <div key={i}>
          第 {i+1} 次 · {call.frames} 张图 · 输入 {call.input ?? "未知"} · 缓存 {call.cached ?? "未知"} · 输出 {call.output ?? "未知"} · 估价 {call.estimate ?? "未知"} · 实扣 {call.billed ?? "未知"}
        </div>)}
      </details>}
      {(result.state === "answered" || (running && live?.answer)) && (
        <p className="agent-reply flow-answer" data-studio-content="assistant">
          {result.state === "answered" ? result.answer : live?.answer}
        </p>
      )}
      {ready && !previewLoading && result.summary && (
        <p className="agent-reply flow-answer" data-studio-content="assistant">{result.summary}</p>
      )}
      {(running || previewLoading) && current && (
        <span className="agent-sr" role="status">{live?.stopping ? "正在停止" : titles[current]}</span>
      )}
      {stopped && (
        <p className="agent-result" role="status">{result.state === "stopped" ? "已停止" : "生成已中断"}</p>
      )}
    </article>
  );
}
