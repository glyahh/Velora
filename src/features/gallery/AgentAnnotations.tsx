import { Check, Crosshair, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { captureFrame } from "./reference";
import "./agent-annotations.css";

export type Annotation = { x: number; y: number; text: string; target?: string };
type Point = Pick<Annotation, "x" | "y" | "target">;
type Editor = Point & { index: number };

export function annotationPrompt(notes: Annotation[]) {
  if (!notes.length) return "";
  const lines = notes.map(({ x, y, text, target }, i) =>
    `${i + 1}. 横向 ${(x * 100).toFixed(1)}%，纵向 ${(y * 100).toFixed(1)}%${target ? `（元素 ${target}）` : ""} — ${text}`
  );
  return "\n用户在当前草稿中的标注位置（从预览左上角算）：\n" + lines.join("\n");
}

// WebView captures the whole window. Keep overlays transparent through the crop,
// including when an automatic reference and a manual cover capture overlap.
export async function captureArtwork(frame: HTMLIFrameElement) {
  frame.dataset.captures = String(Number(frame.dataset.captures ?? 0) + 1);
  try {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    if (!frame.isConnected) throw new Error("预览已关闭");
    return await captureFrame(frame);
  } finally {
    const remaining = Number(frame.dataset.captures) - 1;
    if (remaining) frame.dataset.captures = String(remaining);
    else delete frame.dataset.captures;
  }
}

function position({ x, y }: Point) {
  return { "--pin-x": x * 100 + "%", "--pin-y": y * 100 + "%" } as CSSProperties;
}

function AnnotationEditor({ point, original, save, cancel }: {
  point: Point;
  original?: Annotation;
  save: (text: string) => void;
  cancel: () => void;
}) {
  const [text, setText] = useState(original?.text ?? "");
  const composing = useRef(false);
  return (
    <form className="agent-note-editor" style={position(point)} data-above={point.y > .5}
      onSubmit={event => {
        event.preventDefault();
        if (text.trim() && !composing.current) save(text.trim());
      }}>
      <textarea autoFocus rows={1} aria-label="标注内容" placeholder="添加标注" value={text}
        onChange={event => setText(event.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={event => {
          if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
            event.stopPropagation();
            return;
          }
          if (event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          event.currentTarget.form?.requestSubmit();
        }} />
      <button type="button" title="取消标注" aria-label="取消标注" onClick={cancel}><X size={15}/></button>
      <button type="submit" title="保存标注" aria-label="保存标注" disabled={!text.trim()} data-studio-accent>
        <Check size={16} strokeWidth={2.3}/>
      </button>
    </form>
  );
}

export function useAnnotations({ notes, replace, showArtwork, ready, disabled }: {
  notes: Annotation[];
  replace: (notes: Annotation[]) => void;
  showArtwork: () => void;
  ready: boolean;
  disabled: boolean;
}) {
  const [picking, setPicking] = useState(false);
  const [editor, setEditor] = useState<Editor>();
  const [highlight, setHighlight] = useState<number>();
  const layer = useRef<HTMLButtonElement>(null);
  const tool = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const locked = disabled || !ready || Boolean(editor);
  const pending = editor && editor.index === notes.length;

  function reset() {
    setPicking(false);
    setEditor(undefined);
    setHighlight(undefined);
  }
  function closeEditor() {
    setEditor(undefined);
    setHighlight(undefined);
    if (!picking) tool.current?.focus({ preventScroll: true });
  }
  function escape() {
    if (editor) return closeEditor();
    reset();
    tool.current?.focus({ preventScroll: true });
  }
  function edit(index: number) {
    showArtwork();
    const { x, y, target } = notes[index];
    setEditor({ index, x, y, target });
  }
  function save(text: string) {
    if (!editor || disabled) return;
    const next = notes.slice();
    const { x, y, index, target } = editor;
    next[index] = { x, y, text, target };
    replace(next);
    closeEditor();
  }
  useLayoutEffect(() => {
    if (picking && !editor) layer.current?.focus({ preventScroll: true });
  }, [picking, editor, ready]);
  useLayoutEffect(() => {
    if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth;
  }, [notes.length]);
  useLayoutEffect(() => {
    const selected = editor?.index ?? highlight;
    if (selected !== undefined) {
      strip.current?.children[selected]?.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [editor, highlight]);

  const overlay = (
    <div className="agent-notes">
      {picking && (
        <button type="button" ref={layer} className="agent-annotation-layer" aria-label="标注画布位置"
          disabled={locked} onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = (distance: number, size: number) =>
              event.detail === 0 ? .5 : Math.max(0, Math.min(1, distance / size));
            setEditor({
              index: notes.length,
              x: ratio(event.clientX - rect.left, rect.width),
              y: ratio(event.clientY - rect.top, rect.height),
            });
          }} />
      )}
      {notes.map((note, index) => (
        <button type="button" key={index} style={position(note)} className="agent-annotation-pin"
          aria-label={`画布标注 ${index + 1}`} title={note.text} disabled={locked}
          data-active={editor?.index === index || highlight === index}
          onPointerEnter={() => setHighlight(index)} onPointerLeave={() => setHighlight(undefined)}
          onFocus={() => setHighlight(index)} onBlur={() => setHighlight(undefined)}
          onClick={() => edit(index)}>{index + 1}</button>
      ))}
      {pending && <span className="agent-annotation-pin" data-active="true" style={position(editor)}>{notes.length + 1}</span>}
      {editor && <AnnotationEditor point={editor} original={notes[editor.index]} save={save} cancel={closeEditor}/>}
    </div>
  );
  const chips = notes.length > 0 && (
    <div className="agent-note-strip" ref={strip} role="group" aria-label="本轮标注">
      {notes.map((note, index) => (
        <div className="agent-note-chip" key={index} data-active={editor?.index === index || highlight === index}
          onPointerEnter={() => setHighlight(index)} onPointerLeave={() => setHighlight(undefined)}
          onFocus={() => setHighlight(index)} onBlur={() => setHighlight(undefined)}>
          <button type="button" disabled={locked} aria-label={`编辑标注 ${index + 1}`} title={note.text}
            onClick={() => edit(index)}>
            <b>{index + 1}</b><span data-studio-content="user">{note.text}</span>
          </button>
          <button type="button" disabled={disabled || Boolean(editor)} aria-label={`删除标注 ${index + 1}`}
            title="删除标注" onClick={() => {
              replace(notes.filter((_, i) => i !== index));
              setHighlight(undefined);
            }}><X size={13}/></button>
        </div>
      ))}
    </div>
  );
  const button = (
    <button type="button" className="agent-icon" disabled={disabled || !ready} ref={tool}
      aria-label="点选标注" title={picking || editor ? "退出标注" : "点选标注"} aria-pressed={picking || Boolean(editor)}
      onClick={() => {
        if (picking || editor) return reset();
        showArtwork();
        setPicking(true);
      }}><Crosshair size={17}/></button>
  );
  function select(point: Point) {
    setPicking(false);
    setEditor({ ...point, index: notes.length });
  }
  return { overlay, chips, button, reset, escape, select, open: picking || Boolean(editor), editing: Boolean(editor) };
}
