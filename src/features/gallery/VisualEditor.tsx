import { ArrowUpRight, CodeXml, Columns2, Pencil, X } from "lucide-react";
import { useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { changeSelectedText, type EditBox, type TextTarget, type VisualTarget } from "./visualEdit";
import "./visual-editor.css";

function validBox(box: EditBox | undefined) {
  return box && [box.x, box.y, box.w, box.h].every(n => Number.isFinite(n) && n >= 0 && n <= 1);
}

export function useVisualEditor({ stage, version, enabled, annotate, save, source, compare }: {
  stage: RefObject<HTMLDivElement | null>;
  version?: { id: string; html: string; number: number };
  enabled: boolean;
  annotate: (point: { x: number; y: number; target: string }) => void;
  save: (html: string) => void;
  source?: () => void;
  compare?: () => void;
}) {
  const [session, setSession] = useState<{ versionId: string; token: string; frame: HTMLIFrameElement }>();
  const [box, setBox] = useState<EditBox>();
  const [selected, setSelected] = useState<TextTarget>();
  const [value, setValue] = useState("");
  const composing = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const open = !!session && enabled && session.versionId === version?.id;

  function close(focus = true) {
    setSession(undefined);
    setSelected(undefined);
    setBox(undefined);
    composing.current = false;
    if (focus) requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }
  function start() {
    const frame = stage.current?.querySelector<HTMLIFrameElement>('iframe[title="草稿预览"]');
    if (frame && version) setSession({ versionId: version.id, token: crypto.randomUUID(), frame });
  }
  const receive = useEffectEvent((event: MessageEvent) => {
    if (!open || !session || event.source !== session.frame.contentWindow || event.origin !== "null" || event.data?.token !== session.token) return;
    const data = event.data;
    if (data.kind === "studio:edit-escape") return close();
    if (data.kind === "studio:edit-hover" || data.kind === "studio:edit-box") {
      setBox(validBox(data.box) ? data.box : undefined);
    }
    if (data.kind !== "studio:edit-select" || selected) return;
    const hit: VisualTarget = data.target;
    if (!hit || !validBox(hit.box) || ![hit.x, hit.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1) ||
        typeof hit.description !== "string" || hit.description.length > 500) return;
    const text = hit.text;
    if (version && text && Number.isSafeInteger(text.parent) && text.parent >= 0 && Number.isSafeInteger(text.index) && text.index >= 0 &&
        typeof text.original === "string" && changeSelectedText(version.html, text, text.original) !== undefined) {
      setSelected(text);
      setValue(text.original);
      setBox(hit.box);
    } else {
      close(false);
      annotate({ x: hit.x, y: hit.y, target: hit.description });
    }
  });
  const escape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      close();
    }
  });
  useLayoutEffect(() => {
    if (!session || !open) return;
    const send = (kind: string) => session.frame.contentWindow?.postMessage({ kind, token: session.token }, "*");
    window.addEventListener("message", receive);
    window.addEventListener("keydown", escape);
    send("studio:edit-start");
    return () => {
      send("studio:edit-stop");
      window.removeEventListener("message", receive);
      window.removeEventListener("keydown", escape);
    };
  }, [session, open]);
  useLayoutEffect(() => {
    if (session && !open) close(false);
  }, [session, open]);
  useLayoutEffect(() => {
    if (selected) field.current?.focus({ preventScroll: true });
  }, [selected]);
  function edit(next: string) {
    setValue(next);
    session?.frame.contentWindow?.postMessage({ kind: "studio:edit-value", token: session.token, value: next }, "*");
  }
  function confirm() {
    if (!open || !version || !selected || composing.current || value === selected.original) return;
    const next = changeSelectedText(version.html, selected, value);
    if (next === undefined) return;
    close();
    save(next);
  }
  function toggle(button: HTMLButtonElement) {
    trigger.current = button;
    if (open) close();
    else start();
  }
  return {
    open,
    close,
    control: <button type="button" className="titlebar-tool-btn" aria-label="局部编辑" title="局部编辑"
      aria-pressed={open} disabled={!enabled} onClick={event => toggle(event.currentTarget)}><Pencil size={16}/></button>,
    highlight: open && box && <div aria-hidden="true" className="agent-edit-highlight" data-selected={!!selected}
      style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }}/>,
    editor: open && <form className="agent-visual-editor" onSubmit={event => { event.preventDefault(); confirm(); }}>
      <div className="agent-visual-editor-heading">
        <strong>局部编辑</strong><span>v{version?.number}</span>
        {compare && <button type="button" className="agent-icon" aria-label="拖动对照" title="拖动对照"
          disabled={!!selected && value !== selected.original} onClick={() => { close(false); compare(); }}><Columns2 size={16}/></button>}
        {source && <button type="button" className="agent-icon" aria-label="编辑 HTML" title="编辑 HTML"
          disabled={!!selected && value !== selected.original} onClick={() => { close(false); source(); }}><CodeXml size={16}/></button>}
        <button type="button" className="agent-icon" aria-label="退出局部编辑" title="退出局部编辑" onClick={() => close()}><X size={16}/></button>
      </div>
      {selected ? <div className="agent-visual-editor-input">
        <textarea ref={field} rows={1} aria-label="编辑文字" value={value} onChange={event => edit(event.target.value)}
          onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !composing.current && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}/>
        <button className="agent-visual-save" type="submit" disabled={value === selected.original}><ArrowUpRight size={16}/>另建修订稿</button>
      </div> : <span className="agent-visual-hint">点选画面中的文字或元素</span>}
    </form>,
  };
}
