import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Images,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Trash2,
  ArrowRight,
  Check,
  CircleEqual,
  Heart,
  HeartCrack,
  Maximize,
  Minimize,
  MoreHorizontal,
  StepForward,
  Undo2,
  X,
} from "lucide-react";
import { reportFailure, reportSuccess } from "@/components/studio/StudioNotice";
import {
  finish,
  answer,
  apply,
  screen,
  selections,
  start,
  type Study,
  type Answer,
  type Command,
} from "./adaptive";
import type { useTaste } from "./Taste";
import { useSamples } from "./Cards";
export { loadLocalSongs } from "./Cards";
import { Comparison } from "./Pieces";
import "./study.css";

type Props = { taste: ReturnType<typeof useTaste>; close: (completed?: boolean) => void };
type View = ReturnType<typeof screen>;
type Ask = Extract<View, { kind: "ask" }>;

function Dock({
  question,
  chosen,
  submit,
}: {
  question: Ask;
  chosen: string[];
  submit: (a: Answer) => void;
}) {
  const items: { name: string; icon: ReactNode; answer: Answer }[] = [];
  if (question.options.length === 2) items.push({ name: "都喜欢", icon: <Heart />, answer: "either" });
  items.push(
    { name: "都不喜欢", icon: <HeartCrack />, answer: "neither" },
    { name: "没差别", icon: <CircleEqual />, answer: "same" },
    { name: "跳过", icon: <StepForward />, answer: "skip" },
  );
  if (question.limit > 1) items.push({ name: "继续", icon: <ArrowRight />, answer: { pick: chosen } });
  const [active, setActive] = useState(
    question.limit > 1 ? items.length - 1 : question.options.length === 2 ? 0 : 1,
  );
  const pointer = useRef<{ id: number; x: number } | null>(null);
  const dragging = useRef(false);
  useLayoutEffect(() => {
    if (chosen.length) setActive(items.length - 1);
  }, [chosen.length, items.length]);
  return (
    <div
      id="actions"
      className="glass"
      role="group"
      aria-label="答题操作"
      style={{ "--at": active } as CSSProperties}
      onPointerDown={(e) => {
        if (e.isPrimary && e.button === 0) {
          pointer.current = { id: e.pointerId, x: e.clientX };
          dragging.current = false;
        }
      }}
      onPointerMove={(e) => {
        const p = pointer.current;
        if (!p || p.id !== e.pointerId || !e.buttons) return;
        if (!dragging.current && Math.abs(e.clientX - p.x) > 8) {
          e.currentTarget.setPointerCapture(e.pointerId);
          dragging.current = true;
        }
        if (!dragging.current) return;
        const r = e.currentTarget.getBoundingClientRect();
        setActive(
          Math.max(
            0,
            Math.min(items.length - 1, Math.floor(((e.clientX - r.left) * items.length) / r.width)),
          ),
        );
      }}
      onPointerUp={() => (pointer.current = null)}
      onPointerCancel={() => (pointer.current = null)}
      onLostPointerCapture={() => (pointer.current = null)}
    >
      {items.map(({ name, icon, answer }, i) => {
        const next = typeof answer === "object";
        const disabled = next && !chosen.length;
        return (
          <button
            key={name}
            aria-label={name}
            aria-disabled={disabled}
            className={i === active ? "lit" : ""}
            onPointerEnter={(e) => {
              if (e.pointerType !== "touch" && !pointer.current) setActive(i);
            }}
            onFocus={() => setActive(i)}
            onKeyDown={(e) => {
              const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
              if (!step) return;
              e.preventDefault();
              e.currentTarget.parentElement
                ?.querySelectorAll("button")
                [(i + step + items.length) % items.length].focus();
            }}
            onClick={(e) => {
              if (!disabled && (!e.detail || !dragging.current)) submit(answer);
            }}
          >
            {icon}
            <span>
              {name}
              {next && chosen.length ? " · " + chosen.length : ""}
            </span>
          </button>
        );
      })}
    </div>
  );
}
function SelectedSample({ option }: { option: ReturnType<typeof selections>[number] }) {
  const sample = useSamples();
  return sample(option);
}
function Preview({ session }: { session: Study }) {
  const items = selections(session);
  const [index, move] = useState(0);
  const count = items.length;
  return (
    <div id="results">
      <article key={index} data-studio-content="artwork">
        <SelectedSample option={items[index]} />
      </article>
      {count > 1 && (
        <div className="browse">
          <button aria-label="上一件" onClick={() => move((index + count - 1) % count)}>
            <ChevronLeft />
          </button>
          {Array.from({ length: count }, (_, i) => (
            <i key={i} className={i === index ? "active" : ""} />
          ))}
          <button aria-label="下一件" onClick={() => move((index + 1) % count)}>
            <ChevronRight />
          </button>
        </div>
      )}
    </div>
  );
}
function Group({
  q,
  submit,
  submitUndo,
  chosen,
  set,
}: {
  chosen: string[];
  set: (ids: string[]) => void;
  q: Ask;
  submitUndo: () => void;
  submit: (a: Answer) => void;
}) {
  const [round, replay] = useState(0),
    [slow, slowDown] = useState(false);
  const [large, zoom] = useState<string>();
  const sample = useSamples();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  function shrink() {
    zoom(undefined);
    if (large) buttons.current.get(large)?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!large) return;
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && !(e.target instanceof Element && e.target.closest(".details"))) {
        e.preventDefault();
        e.stopPropagation();
        shrink();
      }
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [large]);
  function pick(id: string) {
    if (q.limit === 1) {
      submit({ pick: [id] });
      return;
    }
    if (chosen.includes(id)) set(chosen.filter((x) => x !== id));
    else if (chosen.length < q.limit) set([...chosen, id]);
    else {
      reportFailure("操作失败", "最多选两件，请先取消一件");
      return;
    }
    shrink();
  }
  return (
    <>
      <Comparison.Provider value={{ round, slow }}>
        <div id="grid" data-size={q.options.length}>
          {large && <div className="shade" onClick={shrink} />}
          {q.options.map((o, i) => {
            const name = "ABCD"[i],
              on = chosen.includes(o.id),
              big = large === o.id;
            return (
              <div className="slot" key={o.id}>
                <article
                  aria-label={"方案 " + name}
                  inert={!!large && !big}
                  className={(on ? "selected " : "") + (big ? "magnified" : "")}
                >
                  <div data-studio-content="artwork">{sample(o)}</div>
                  <div className="barline">
                    <b>{name}</b>
                    <button
                      className="zoom"
                      ref={(el) => {
                        if (el) buttons.current.set(o.id, el);
                        else buttons.current.delete(o.id);
                      }}
                      aria-label={big ? "收起" : "放大 " + name}
                      onClick={() => (big ? shrink() : zoom(o.id))}
                    >
                      {big ? <Minimize /> : <Maximize />}
                    </button>
                    <button
                      className="pick"
                      aria-label={"选择 " + name}
                      aria-pressed={q.limit === 1 ? undefined : on}
                      onClick={() => pick(o.id)}
                    >
                      {on ? (
                        <>
                          <Check />
                          已选
                        </>
                      ) : (
                        "选这版"
                      )}
                    </button>
                  </div>
                </article>
              </div>
            );
          })}
        </div>
      </Comparison.Provider>
      {q.id === "saves" && !large && (
        <div className="compare-tools">
          <button onClick={() => replay(round + 1)}>一起试</button>
          <button aria-pressed={slow} onClick={() => slowDown(!slow)}>
            慢放
          </button>
        </div>
      )}
      <footer inert={!!large}>
        <button
          id="undo"
          className="soft"
          aria-label="上一步"
          disabled={q.index === 1}
          onClick={() => submitUndo()}
        >
          <Undo2 />
          上一步
        </button>
        <Dock question={q} chosen={chosen} submit={submit} />
      </footer>
    </>
  );
}

export default function TasteStudy({ taste, close }: Props) {
  const { profile, save, saving } = taste;
  const [chosen, setChosen] = useState<string[]>([]);
  const [first] = useState(() =>
    start(
      crypto.getRandomValues(new Uint32Array(1))[0],
      matchMedia("(prefers-reduced-motion: reduce)").matches,
    ),
  );
  const stored = profile?.adaptive;
  const session = !stored ? first : stored.path.length ? stored : { ...stored, reduced: first.reduced };
  const q = screen(session);
  const ref = useRef<HTMLDialogElement>(null);
  const [panel, setPanel] = useState<"replay" | "clear" | "restart">();
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    ref.current?.scrollTo(0, 0);
  }, [session]);
  if (!profile || q.kind !== "ask") return null;
  const data = profile;
  const questionId = q.id;
  async function act(cmd: Command) {
    if (saving) return;
    const next = cmd === "restart" || cmd === "undo" ? apply(session, cmd) : answer(session, questionId, cmd);
    const result = finish(next);
    if (
      !(await save({
        ...data,
        completed: result?.changed ? null : data.completed,
        adaptive: result?.saved ?? next,
      }))
    )
      return;
    if (result) {
      close(true);
      reportSuccess(result.changed ? "已保存审美偏好" : "本轮未更新偏好");
      return;
    }
    setChosen([]);
    setPanel(undefined);
  }
  function back() {
    if (!saving) {
      if (panel) setPanel(undefined);
      else close();
    }
  }
  function manage(action: typeof panel) {
    menu.current?.hidePopover();
    setPanel(action);
  }
  return createPortal(
    <dialog
      ref={ref}
      className="taste-study"
      aria-label="审美测试"
      onCancel={(e) => {
        e.preventDefault();
        back();
      }}
    >
      <main>
        <header>
          <div id="meter">
            {!panel && (
              <>
                <span>第 {q.index} 组</span>
                {Array.from({ length: q.total }, (_, i) => (
                  <i key={i} className={i < q.index - 1 ? "past" : i === q.index - 1 ? "now" : ""} />
                ))}
              </>
            )}
          </div>
          {!panel && (
            <>
              <button className="tools" aria-label="管理审美记录" popoverTarget="study-menu">
                <MoreHorizontal />
              </button>
              <div
                ref={menu}
                popover="auto"
                id="study-menu"
                onKeyDown={(e) => {
                  if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
                  e.preventDefault();
                  const entries = Array.from(
                    e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
                  );
                  const i = entries.indexOf(document.activeElement as HTMLButtonElement);
                  entries[(i + entries.length + (e.key === "ArrowDown" ? 1 : -1)) % entries.length]?.focus();
                }}
              >
                {selections(session).length > 0 && (
                  <button onClick={() => manage("replay")}>
                    <Images />
                    回看选择
                  </button>
                )}
                <button onClick={() => manage("restart")}>
                  <RotateCcw />
                  重新测试
                </button>
                <button
                  disabled={!profile.adaptive && !profile.pending && !profile.completed}
                  onClick={() => manage("clear")}
                >
                  <Trash2 />
                  清除记录
                </button>
              </div>
            </>
          )}
          <button id="close" aria-label="关闭" onClick={back}>
            <X />
          </button>
        </header>
        {panel === "replay" ? (
          <>
            <div id="heading">
              <h1>我的选择</h1>
            </div>
            <Preview session={session} />
            <footer>
              <button className="primary" onClick={back}>
                返回
              </button>
            </footer>
          </>
        ) : panel ? (
          <section id="home">
            <p>{panel === "clear" ? "清除测试记录？手选风格会保留。" : "重新测试？已保存的偏好会保留。"}</p>
            <button className="soft" onClick={back}>
              取消
            </button>
            <button
              className="primary"
              disabled={saving}
              onClick={async () => {
                if (panel === "clear") {
                  if (await save({ completed: null, pending: null })) {
                    setChosen([]);
                    setPanel(undefined);
                  }
                } else await act("restart");
              }}
            >
              {panel === "clear" ? "确认清除审美记录" : "确定"}
            </button>
          </section>
        ) : (
          <>
            <div id="heading">
              <h1 aria-live="polite">{q.title}</h1>
            </div>
            <Group
              chosen={chosen}
              set={setChosen}
              key={q.index}
              q={q}
              submit={act}
              submitUndo={() => act("undo")}
            />
          </>
        )}
      </main>
    </dialog>,
    document.body,
  );
}
