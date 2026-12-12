import { ArrowDown, ArrowUp } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { AgencyPrismLight } from "./AgentHistoryLight";

type HistoryEntry = { id: string; brief: string; number: number; operation?: "generated" | "edited" };
type PositionStyle = CSSProperties & { "--history-x": string; "--history-y": string };

export function AgentHistory({
  versions,
  index,
  disabled,
  select,
}: {
  versions: readonly HistoryEntry[];
  index: number;
  disabled: boolean;
  select: (index: number) => void;
}) {
  const dial = useRef<HTMLDivElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const lastWheel = useRef(0);
  const pendingFocus = useRef<number | undefined>(undefined);
  const ignoreClick = useRef(0);
  const gesture = useRef<{ pointer: number; y: number; index: number; moved: boolean } | undefined>(undefined);
  const [drag, setDrag] = useState<number | null>(null);
  const initialIndex = useRef(index);
  useEffect(() => {
    items.current[initialIndex.current]?.focus({ preventScroll: true });
  }, []);

  function choose(value: number, focus = false) {
    if (disabled) return;
    const next = Math.min(versions.length - 1, Math.max(0, Math.round(value)));
    if (focus && index !== next) pendingFocus.current = next;
    if (focus && index === next) items.current[next]?.focus({ preventScroll: true });
    select(next);
  }

  useLayoutEffect(() => {
    if (pendingFocus.current === index) {
      pendingFocus.current = undefined;
      items.current[index]?.focus({ preventScroll: true });
    }
  }, [index]);

  useEffect(() => {
    const element = dial.current;
    if (!element) return;
    function spin(event: WheelEvent) {
      if (disabled || event.ctrlKey || gesture.current) return;
      const next = index + Math.sign(event.deltaY || event.deltaX);
      if (next === index || next < 0 || next >= versions.length) return;
      event.preventDefault();
      if (performance.now() - lastWheel.current < 180) return;
      lastWheel.current = performance.now();
      select(next);
    }
    element.addEventListener("wheel", spin, { passive: false });
    return () => element.removeEventListener("wheel", spin);
  }, [disabled, index, select, versions.length]);

  return (
    <aside className="agent-history" id="agent-history" aria-label="历史版本">
      <div className="agent-history-light" aria-hidden="true">
        <AgencyPrismLight
          intensity={1.1}
          opacity={0.34}
          grain={0.28}
          speed={0.3}
          origin={{ x: 0.03, y: 0.5 }}
          fadeEdges
          style={{ height: "100%" }}
        />
      </div>
      <div
        className="agent-history-dial"
        ref={dial}
        data-dragging={drag !== null}
        onPointerDown={(event) => {
          if (disabled || event.button !== 0) return;
          gesture.current = { pointer: event.pointerId, y: event.clientY, index, moved: false };
        }}
        onPointerMove={(event) => {
          const current = gesture.current;
          if (!current || current.pointer !== event.pointerId) return;
          const delta = event.clientY - current.y;
          if (!current.moved && Math.abs(delta) >= 7) {
            current.moved = true;
            event.currentTarget.setPointerCapture(event.pointerId);
          }
          if (current.moved) {
            setDrag(Math.max(-0.2, Math.min(versions.length - 0.8, current.index - delta / 82)));
          }
        }}
        onPointerUp={(event) => {
          const current = gesture.current;
          if (current?.pointer !== event.pointerId) return;
          if (current.moved) {
            ignoreClick.current = performance.now() + 220;
            choose(drag ?? index);
          }
          gesture.current = undefined;
          setDrag(null);
        }}
        onPointerLeave={() => { if (!gesture.current?.moved) gesture.current = undefined; }}
        onPointerCancel={() => {
          gesture.current = undefined;
          setDrag(null);
        }}
      >
        <i className="agent-history-arc" aria-hidden="true" />
        <i className="agent-history-pin" aria-hidden="true" />
        <nav aria-label="草稿版本">
          {versions.map((version, i) => {
            const offset = i - (drag ?? index);
            const angle = Math.max(-3.2, Math.min(3.2, offset)) * 0.293;
            const style: PositionStyle = {
              "--history-x": 283 * (1 - Math.cos(angle)) + "px",
              "--history-y": 283 * Math.sin(angle) + "px",
              opacity: i === index ? 1 : 0.83,
            };
            return (
              <button
                key={version.id}
                ref={(node) => { items.current[i] = node; }}
                type="button"
                className="agent-history-entry"
                title={version.brief}
                style={style}
                hidden={i !== index && Math.abs(offset) > 3.1}
                aria-pressed={i === index}
                tabIndex={i === index ? 0 : -1}
                disabled={disabled}
                onClick={(event) => {
                  if (event.detail === 0 || performance.now() >= ignoreClick.current) choose(i);
                }}
                onKeyDown={(event) => {
                  if (["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"].includes(event.key)) {
                    event.preventDefault();
                    choose(index + (["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1), true);
                  } else if (event.key === "Home" || event.key === "End") {
                    event.preventDefault();
                    choose(event.key === "Home" ? 0 : versions.length - 1, true);
                  }
                }}
              >
                <small>v{version.number}</small>
                <span data-studio-content={version.operation === "generated" ? "user" : undefined}>
                  {version.brief.slice(0, 48) || "草稿"}
                </span>
              </button>
            );
          })}
        </nav>
      </div>
      <div className="agent-history-actions">
        <button type="button" className="agent-icon" aria-label="上一版本" disabled={disabled || index === 0} onClick={() => choose(index - 1)}>
          <ArrowUp size={17} />
        </button>
        <button type="button" className="agent-icon" aria-label="下一版本" disabled={disabled || index === versions.length - 1} onClick={() => choose(index + 1)}>
          <ArrowDown size={17} />
        </button>
      </div>
    </aside>
  );
}
