import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Maximize } from "lucide-react";
import "./focus-preview.css";

// This script is added to the temporary preview only, never the saved package.
export function withPreviewExit(html: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const bridge = doc.createElement("script");
  bridge.textContent = `(() => {
    const exit = () => parent.postMessage("studio:exit-focus", "*");
    addEventListener("keydown", e => {
      if (e.isTrusted && e.key === "Escape" && !e.isComposing) exit();
    }, true);
    addEventListener("dblclick", e => {
      if (!e.isTrusted || e.defaultPrevented) return;
      const selection = getSelection();
      if (selection?.rangeCount && !selection.isCollapsed &&
          Array.from(selection.getRangeAt(0).getClientRects()).some(r =>
            e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom)) return;
      if (e.target.closest("button,a,input,textarea,select,video,audio,[role],[contenteditable],[tabindex],label")) return;
      if (e.target.matches("html,body,main,section,div,canvas,svg")) exit();
    });
  })();`;
  doc.head.prepend(bridge);
  return "<!doctype html>" + doc.documentElement.outerHTML;
}

export function useFocusPreview(stage: RefObject<HTMLDivElement | null>, enabled: boolean) {
  const [focused, setFocused] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!enabled) setFocused(false);
    if (!focused || !enabled) return;
    const frame = stage.current?.querySelector("iframe");
    function leave() {
      setFocused(false);
      requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
    }
    function keyboard(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.isComposing) leave();
    }
    function message(e: MessageEvent) {
      if (frame && e.source === frame.contentWindow && e.data === "studio:exit-focus") leave();
    }
    window.addEventListener("keydown", keyboard);
    window.addEventListener("message", message);
    frame?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("keydown", keyboard);
      window.removeEventListener("message", message);
    };
  }, [stage, enabled, focused]);
  return {
    focused: focused && enabled,
    control: enabled && <button ref={trigger} type="button" className="titlebar-tool-btn" title="专注预览"
      aria-label="专注预览" onClick={() => setFocused(true)}><Maximize size={16}/></button>,
  };
}

export function useComposerLayout(form: RefObject<HTMLFormElement | null>, value: string, attached: boolean) {
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => {
    const element = form.current;
    const field = element?.querySelector("textarea");
    if (!element || !field) return;
    const context = document.createElement("canvas").getContext("2d")!;
    function measure() {
      const style = getComputedStyle(field!);
      context.font = style.font || style.fontSize + " " + style.fontFamily;
      const tools = element!.querySelector<HTMLElement>(".engine");
      const actions = element!.querySelector<HTMLElement>(".agent-compose-actions")!;
      const room = element!.clientWidth - (tools?.offsetWidth ?? 0) - actions.offsetWidth - 88;
      setExpanded(attached || value.includes("\n") || (!!value && context.measureText(value).width > room));
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    const tools = element.querySelector(".engine");
    if (tools) observer.observe(tools);
    measure();
    return () => observer.disconnect();
  }, [form, value, attached]);
  return expanded;
}
