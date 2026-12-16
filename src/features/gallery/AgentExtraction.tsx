import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  ArrowRight, ArrowUp, Check, ChevronLeft, ChevronRight, Layers, LoaderCircle,
  MousePointer2, Redo2, RotateCw, Square, Undo2, X,
} from "lucide-react";
import { captureFrame } from "./reference";
import { reportFailure } from "@/components/studio/StudioNotice";
import { openDraftPreview, releasePreview, type PreviewTicket } from "./preview";
import type { Choice, ExtractionProps, Mark, Piece, ScopeReply, Target } from "./extraction";
import "./agent-extraction.css";

type Turn = {
  brief: string;
  text: string;
  scope: Target[];
  boxes: ScopeReply["boxes"];
  question?: ScopeReply;
  evidence?: ScopeReply["evidence"];
  marks: Mark[];
  redo: Mark[];
};

function advance(previous: Turn, reply: ScopeReply, brief: string): Turn {
  return {
    brief, text: "", marks: [], redo: [], boxes: reply.boxes, evidence: reply.evidence,
    scope: reply.status === "ready" ? reply.parts : previous.scope,
    question: reply.status === "clarify" ? reply : undefined,
  };
}

function highlight(ids: number[], boxes: Turn["boxes"]) {
  const hits = ids.map(id => boxes[id]).filter(Boolean);
  if (!hits.length) return;
  const left = Math.min(...hits.map(m => m.x - m.w / 2));
  const right = Math.max(...hits.map(m => m.x + m.w / 2));
  const top = Math.min(...hits.map(m => m.y - m.h / 2));
  const bottom = Math.max(...hits.map(m => m.y + m.h / 2));
  return { x: (left + right) / 2, y: (top + bottom) / 2, w: right - left, h: bottom - top };
}

function Marker({ mark, index, active }: { mark: Mark; index?: number; active?: boolean }) {
  return <i data-active={active} data-point={!mark.w} style={{
    left: mark.x * 100 + "%", top: mark.y * 100 + "%",
    width: mark.w * 100 + "%", height: mark.h * 100 + "%",
  }}>{index !== undefined && <b>{index + 1}</b>}</i>;
}

function Selection({ turn, focus, pointing, add }: {
  turn: Turn; focus: number; pointing: boolean; add: (m: Mark) => void;
}) {
  const origin = useRef<{ x: number; y: number; id: number } | null>(null);
  const [drag, setDrag] = useState<Mark>();
  const choices = turn.question?.choices.filter(c => c.label === turn.text.trim());
  function measure(e: PointerEvent<HTMLDivElement>) {
    const start = origin.current;
    if (!start || e.pointerId !== start.id) return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
    const y = Math.max(0, Math.min(r.height, e.clientY - r.top));
    const w = Math.abs(x - start.x), h = Math.abs(y - start.y);
    if (w < 5 || h < 5) return { x: start.x / r.width, y: start.y / r.height, w: 0, h: 0 };
    return { x: (x + start.x) / (2 * r.width), y: (y + start.y) / (2 * r.height), w: w / r.width, h: h / r.height };
  }
  function reset() {
    origin.current = null;
    setDrag(undefined);
  }
  return <div className="extract-selection" data-pointing={pointing} aria-hidden="true"
    onPointerDown={e => {
      if (!pointing || !e.isPrimary || e.button !== 0) return;
      const r = e.currentTarget.getBoundingClientRect();
      origin.current = { x: e.clientX - r.left, y: e.clientY - r.top, id: e.pointerId };
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e => { if (origin.current) setDrag(measure(e)); }}
    onPointerUp={e => {
      const m = measure(e);
      if (m && pointing) add(m);
      reset();
    }}
    onLostPointerCapture={reset} onPointerCancel={reset}>
    {(choices ?? turn.scope).map((item, i) => {
      if (!choices && turn.scope.length > 3 && i !== focus) return null;
      const mark = highlight(item.ids, turn.boxes);
      return mark && <Marker key={i} mark={mark} index={i} active={i === focus || !!choices}/>;
    })}
    {turn.marks.map((m, i) => <Marker key={i} index={i} mark={m} active/>)}
    {drag && <Marker mark={drag} active/>}
  </div>;
}

function Choices({ items, text, choose }: { items: Choice[]; text: string; choose: (text: string) => void }) {
  const list = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ back: false, next: false });
  useLayoutEffect(() => {
    const el = list.current!;
    function update() {
      setEdges({ back: el.scrollLeft > 1, next: el.scrollWidth - el.clientWidth - el.scrollLeft > 1 });
    }
    el.scrollLeft = 0;
    const observer = new ResizeObserver(update);
    observer.observe(el.parentElement!);
    el.addEventListener("scroll", update);
    update();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [items]);
  function scroll(direction: number) {
    const el = list.current!;
    el.scrollLeft += direction * Math.max(40, el.clientWidth * .8);
  }
  const arrows = edges.back || edges.next;
  return <div className="extract-row">
    {arrows && <button aria-label="前面的选项" disabled={!edges.back} onClick={() => scroll(-1)}><ChevronLeft/></button>}
    <div ref={list} className="extract-choices" role="group" aria-labelledby="extract-question">
      {items.map(({ label }, i) => <button key={i} title={label} aria-pressed={text === label}
        onClick={() => choose(text === label ? "" : label)}>
        <span>{label}</span></button>)}
    </div>
    {arrows && <button aria-label="后面的选项" disabled={!edges.next} onClick={() => scroll(1)}><ChevronRight/></button>}
  </div>;
}

function Trial({ piece, loaded }: { piece: Piece; loaded: (frame: HTMLIFrameElement) => void }) {
  const [ticket, setTicket] = useState<PreviewTicket>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let disposed = false;
    let active: PreviewTicket | undefined;
    openDraftPreview(piece.files).then(result => {
      if (disposed) return void releasePreview(result);
      active = result;
      setTicket(result);
    }).catch(error => {
      if (disposed) return;
      reportFailure("预览失败", error);
      setFailed(true);
    });
    return () => {
      disposed = true;
      if (active) void releasePreview(active);
    };
  }, [piece.files, retry]);
  return <div className="extract-trial">
    {ticket ? <iframe title="独立试用" src={ticket.url} sandbox="allow-scripts" referrerPolicy="no-referrer" onLoad={event => loaded(event.currentTarget)}/>
      : failed ? <button onClick={() => { setFailed(false); setRetry(retry + 1); }}><RotateCw size={16}/>重试预览</button>
      : <LoaderCircle size={18} aria-label="加载预览"/>}
  </div>;
}

type Candidate = Piece & { checked: boolean };

export function AgentExtraction({ stage, version, initial, engine, locate, extract, publish, close }: ExtractionProps) {
  const [turns, setTurns] = useState<Turn[]>(() => {
    const first: Turn = { text: initial, brief: "", scope: [], marks: [], redo: [], boxes: {} };
    return [first];
  });
  const turn = turns[turns.length - 1];
  const { scope, question, marks, redo, text } = turn;
  const [focus, setFocus] = useState(0);
  const [pointing, setPointing] = useState(true);
  const [pieces, setPieces] = useState<Candidate[]>([]);
  const [index, setIndex] = useState(0);
  const [review, setReview] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const covers = useRef(new WeakMap<Piece["files"], Promise<string | null>>());

  function captureTrial(frame: HTMLIFrameElement) {
    const files = piece.files;
    const ready = new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const image = ready.then(() => frame.isConnected ? captureFrame(frame) : null).catch(error => {
      if (frame.isConnected) reportFailure("预览失败", error);
      return null;
    });
    covers.current.set(files, image);
    setLoaded(true);
  }
  const [panel, setPanel] = useState<"scope" | "pieces" | "info" | "notes" | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState("");
  const job = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const dock = useRef<HTMLElement>(null);
  const piece = pieces[index];
  const selected = pieces.filter(p => p.checked);
  const saving = busy === "正在保存";
  const generate = !question && scope.length > 0 && !marks.length && !text.trim();
  const disabled = !generate && !marks.length && !text.trim();

  useLayoutEffect(() => {
    const source = stage.querySelector<HTMLIFrameElement>("iframe[title='草稿预览']");
    if (!source) return;
    source.inert = pointing || !!turn.evidence || !!busy || review;
    return () => { source.inert = false; };
  }, [stage, pointing, turn.evidence, busy, review]);

  function edit(change: Partial<Turn>) {
    setTurns([...turns.slice(0, -1), { ...turn, ...change }]);
  }
  function changePiece(change: Partial<Candidate>) {
    setPieces(pieces.map((item, i) => i === index ? { ...item, ...change } : item));
  }
  function browse(i: number) {
    if (i !== index || !review) setLoaded(false);
    setIndex(i);
    setPanel(null);
    setReview(true);
  }
  function undo() {
    if (marks.length) edit({ marks: marks.slice(0, -1), redo: [...redo, marks[marks.length - 1]] });
    else if (turns.length > 1) {
      setTurns(turns.slice(0, -1));
      setFocus(0);
      setPieces([]);
    }
  }
  function cancelQuestion() {
    let previous = turns.length - 1;
    while (previous > 0 && turns[previous].question) previous--;
    setTurns(turns.slice(0, previous + 1));
    setPointing(false);
    setFocus(0);
  }
  function stop() {
    if (saving) return;
    job.current?.abort();
    job.current = null;
    setBusy("");
  }
  const escape = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.isComposing || document.querySelector("dialog[open]")) return;
    e.preventDefault();
    e.stopPropagation();
    if (busy) stop();
    else if (panel || message) { setPanel(null); setMessage(""); }
    else if (review) setReview(false);
    else if (question) cancelQuestion();
    else close();
  });
  useEffect(() => {
    const key = (e: KeyboardEvent) => escape(e);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      job.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!panel && !message) return;
    function dismiss(e: Event) {
      if (!dock.current?.contains(e.target as Node)) { setPanel(null); setMessage(""); }
    }
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [panel, message]);
  useLayoutEffect(() => {
    if (!busy && !review && !panel && !message) input.current?.focus({ preventScroll: true });
  }, [busy, review, panel, message, question]);

  async function run() {
    if (job.current || (!review && disabled)) return;
    if (!review && generate && pieces.length) return browse(index);
    const controller = new AbortController();
    job.current = controller;
    const { signal } = controller;
    setPanel(null);
    setMessage("");
    setBusy(review ? "正在保存" : generate ? "正在拆分" : "正在识别");
    try {
      if (review) {
        const batch = await Promise.all(selected.map(async ({ name, files, html, notes }) => ({
          name: name.trim(), files, html, notes, cover: await covers.current.get(files) ?? null,
        })));
        if (!signal.aborted) await publish(batch);
        return;
      }
      if (generate) {
        if (!turn.evidence) throw Error("请重新识别范围");
        const output = await extract(turn.brief, scope, signal, turn.evidence);
        if (signal.aborted) return;
        if (output.length !== scope.length) throw Error("返回的组件数量与选择不符");
        setPieces(output.map(item => ({ ...item, checked: true })));
        browse(0);
        return;
      }
      const request = text.trim() || "请以本次在画面上标记的部分为准。";
      const choice = question?.choices.find(c => c.label === request);
      const evidence = choice?.ids.length ? "（对应画面节点 " + choice.ids.join(",") + "）" : "";
      const brief = question
        ? turn.brief + "\n追问：" + question.message + "\n回答：" + request + evidence
        : scope.length ? turn.brief + "\n纠正：" + request : request;
      const result = await locate(brief, marks, scope, signal, turn.evidence);
      if (signal.aborted) return;
      if (result.status === "answer" || result.status === "unavailable") {
        setMessage(result.message);
        return;
      }
      setTurns([...turns, advance(turn, result, brief)]);
      if (result.status === "ready") { setPieces([]); setIndex(0); }
      setPointing(false);
      setFocus(0);
    } catch (error) {
      if (!signal.aborted) reportFailure(review ? "保存失败" : generate ? "拆分失败" : "识别失败", error);
    } finally {
      if (job.current === controller) {
        job.current = null;
        setBusy("");
      }
    }
  }

  const tools = <div className="extract-row extract-tools">
    <button aria-label="在原画点选或框选" title="在原画点选或框选" aria-pressed={pointing}
      onClick={() => setPointing(!pointing)}><MousePointer2/><span>标记</span></button>
    {(marks.length > 0 || (!question && turns.length > 1)) &&
      <button aria-label={marks.length ? "撤销标记" : "撤销识别"} title={marks.length ? "撤销标记" : "撤销识别"} onClick={undo}><Undo2/></button>}
    {!!redo.length && <button aria-label="恢复标记" title="恢复标记"
      onClick={() => edit({ marks: [...marks, redo[redo.length - 1]], redo: redo.slice(0, -1) })}><Redo2/></button>}
  </div>;
  const field = <textarea ref={input} rows={1} aria-label={question ? "回答 AI 的问题" : "拆分要求"}
    aria-describedby={question ? "extract-question" : undefined}
    placeholder={question ? question.choices.length ? "选择上方答案或直接输入" : "在这里回答，或点选画面" : scope.length ? "要调整哪里？" : "想拆出哪一部分？"}
    value={text} onChange={e => edit({ text: e.target.value })}
    onKeyDown={e => {
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (!e.repeat) void run();
      }
    }}/>;
  const submit = <button className="extract-primary" onClick={run} disabled={disabled}>
    {question ? "发送回答" : generate ? "拆出 " + scope.length + " 件" : scope.length ? "纠正" : "识别"}
    {generate ? <ArrowRight/> : <ArrowUp/>}</button>;

  return <>
    {!review && turn.evidence && createPortal(<img className="extract-frame" alt="识别时的原画" src={turn.evidence.image}/>, stage)}
    {createPortal(review
      ? <Trial key={index} piece={piece} loaded={captureTrial}/>
      : !busy && <Selection turn={turn} focus={focus} pointing={pointing}
          add={mark => edit({ marks: [...marks, mark], redo: [] })}/>, stage)}
    <section className="extract-dock" ref={dock} aria-label={"拆分 v" + version}>
      {(panel || message) && <section className="extract-popup" aria-label="拆分详情">
        <div className="extract-row">
          {panel === "scope" ? "提取范围" : panel === "pieces" ? "独立组件" : panel === "info" ? engine : panel === "notes" && piece ? piece.name : "回复"}
          <button autoFocus aria-label="关闭详情" onClick={() => { setPanel(null); setMessage(""); }}><X/></button>
        </div>
        {message && <p role="status">{message}</p>}
        {panel === "info" && <p>发送 v{version} 的源码、画面、标记和拆分要求给当前模型。</p>}
        {panel === "notes" && piece && <><p>{scope[index].keep}</p>{scope[index].omit && <p>排除　{scope[index].omit}</p>}<p>{piece.notes}</p></>}
        {panel === "scope" && <>
          {scope.map((t, i) => <button key={i} onClick={() => { setFocus(i); setPanel(null); }}>
            <strong>{i + 1}　{t.name}</strong>{t.keep}{t.omit && <small>排除　{t.omit}</small>}</button>)}
          <button onClick={() => { setTurns([{ text: "", brief: "", scope: [], marks: [], redo: [], boxes: {} }]); setPieces([]); setIndex(0); setFocus(0); setPanel(null); setPointing(true); }}>重新选择</button>
        </>}
        {panel === "pieces" && pieces.map((p, i) =>
          <button key={i} onClick={() => browse(i)}>{p.checked ? "✓" : "−"}　{i + 1}　{p.name}</button>)}
      </section>}
      {busy ? <div className="extract-row" role="status">
        <LoaderCircle className="extract-spin"/>{busy}
        {!saving && <button aria-label="停止" title="停止" onClick={stop}><Square/></button>}
      </div> : review ? <>
        <div className="extract-row">
          <button onClick={() => { setPanel(null); setReview(false); }}><ChevronLeft/>调整范围</button>
          <button onClick={() => setPanel("notes")} title="查看保留和排除内容"><Layers/>已选 {selected.length} 件</button>
          <button aria-label="退出拆分" title="退出拆分" onClick={close}><X/></button>
        </div>
        <div className="extract-row">
          <button role="checkbox" aria-checked={piece.checked} aria-label="选中此件" onClick={() => changePiece({ checked: !piece.checked })}>
            {piece.checked ? <Check/> : <Square/>}</button>
          <input aria-label="作品名称" title="重命名" maxLength={100} value={piece.name} onChange={e => changePiece({ name: e.target.value })}/>
          {pieces.length > 1 && <div className="extract-row extract-pages">
            <button aria-label="上一件" onClick={() => browse((index + pieces.length - 1) % pieces.length)}><ChevronLeft/></button>
            <button aria-label="选择组件" onClick={() => setPanel("pieces")}>{index + 1}/{pieces.length}</button>
            <button aria-label="下一件" onClick={() => browse((index + 1) % pieces.length)}><ChevronRight/></button>
          </div>}
          <button className="extract-primary" disabled={!loaded || !selected.length || selected.some(p => !p.name.trim())}
            onClick={run}>保存 {selected.length} 件</button>
        </div>
      </> : question ? <>
        <div className="extract-row">
          <span id="extract-question" data-studio-content="assistant" key={turns.length} role="status" tabIndex={0} title={question.message}>{question.message}</span>
          <button aria-label="取消追问" title="取消追问" onClick={cancelQuestion}><X/></button>
        </div>
        {!!question.choices.length && <Choices items={question.choices} text={text.trim()} choose={answer => {
          edit({ text: answer });
          input.current?.focus({ preventScroll: true });
        }}/>}
        <div className="extract-row extract-answer">{tools}{field}{submit}</div>
      </> : <>
        <div className="extract-row">{field}<button aria-label="退出拆分" title="退出拆分" onClick={close}><X/></button></div>
        <div className="extract-row">{tools}
          <small className="extract-version">v{version}</small>
          {scope.length ? <button className="extract-summary" title="查看范围与排除项" onClick={() => setPanel("scope")}>
            <Layers/><span>{scope.length === 1 ? scope[0].name : "已选 " + scope.length + " 件"}</span></button>
            : <button className="extract-summary" title="模型与发送范围" onClick={() => setPanel("info")}><span>{engine}</span></button>}
          {pieces.length > 0 && generate ? <button className="extract-primary" onClick={() => browse(index)}>继续试用<ArrowRight/></button> : submit}
        </div>
      </>}
    </section>
  </>;
}
