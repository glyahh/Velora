import {
  useState,
  useRef,
  useEffect,
  createContext,
  useContext,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Maximize,
  X,
  ArrowDown,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  RotateCcw,
  Power,
  Grid2X2,
  Minus,
  Plus,
} from "lucide-react";
import type { Option, Piece } from "./adaptive";
import type { usePlayer } from "./Cards";
import { peaks } from "./tracks";
import "./pieces.css";
type Player = ReturnType<typeof usePlayer>;
const seq = (n: number, f: (j: number) => ReactNode) => Array.from({ length: n }, (_, j) => f(j));
const names = ["Fold", "Nightfall", "Bloom", "Signal", "Ripple", "Orbit"];
function Drawing({ n }: { n: number }) {
  return (
    <svg className="drawing" viewBox="0 0 400 400" aria-hidden="true">
      {n === 0 ? (
        seq(33, (i) => (
          <ellipse
            key={i}
            cx="200"
            cy="200"
            rx="185"
            ry="56"
            fill="none"
            stroke="currentColor"
            strokeWidth="5"
            transform={
              "translate(" + (i - 16) * 3 + " " + (i - 16) * 4 + ") rotate(" + (i * 3.2 - 82) + " 200 200)"
            }
          />
        ))
      ) : n === 1 ? (
        seq(100, (i) => {
          let t = i / 100;
          return (
            <path
              key={i}
              stroke={"hsl(" + (190 + 145 * t) + " 99% " + (67 + 8 * Math.sin(t * 9)) + "%)"}
              strokeWidth="1.3"
              opacity=".82"
              fill="none"
              d={
                "M-70 " +
                (235 - 110 * t) +
                " C100 " +
                (590 - 880 * t) +
                " 275 " +
                (-260 + 910 * t) +
                " 470 " +
                (208 - 100 * t)
              }
            />
          );
        })
      ) : n === 2 ? (
        <>
          {seq(13, (i) => (
            <ellipse
              key={i}
              cx="200"
              cy="113"
              rx="38"
              ry="108"
              transform={"rotate(" + (i * 360) / 13 + " 200 200)"}
              fill="currentColor"
            />
          ))}
          <circle cx="200" cy="200" r="42" fill="#ff5e1b" />
        </>
      ) : n === 3 ? (
        seq(22, (i) => (
          <path
            key={i}
            d={"M" + i * 20 + " 400v-" + (220 + 140 * Math.sin(i * 0.39))}
            stroke="currentColor"
            strokeWidth="15"
          />
        ))
      ) : n === 4 ? (
        seq(20, (i) => (
          <circle
            key={i}
            cx="200"
            cy="200"
            r={i * 12 + 15}
            fill="none"
            stroke="currentColor"
            strokeWidth="7"
          />
        ))
      ) : (
        seq(14, (i) => (
          <rect
            key={i}
            x="64"
            y="64"
            width="272"
            height="272"
            rx="33"
            fill="none"
            transform={"rotate(" + i * 6 + " 200 200)"}
            stroke="currentColor"
            strokeWidth="5"
          />
        ))
      )}
    </svg>
  );
}
function Poster({ n }: { n: number }) {
  return (
    <div className={"poster p" + n}>
      <Drawing n={n} />
      <b>{names[n]}</b>
      <small>0{n + 1} / 06</small>
    </div>
  );
}
const events = [
  ["10:30", "字形的边界", "周禾", "A 厅", "从一组手写字出发，看笔画如何变成一整套视觉语言。"],
  ["14:00", "声音的颜色", "林洵", "B 厅", "现场演示如何把一段声音写成可以随节奏变化的图形。"],
  ["16:30", "会动的海报", "许闻", "工坊", "把静态构图拆成图层，亲手编排一段循环动画。"],
];
function Website({ n }: { n: number }) {
  const [day, setDay] = useState(0),
    [open, setOpen] = useState(-1),
    [plan, setPlan] = useState(false),
    [saved, setSaved] = useState<number[]>([]);
  const site = useRef<HTMLDivElement>(null),
    hero = useRef<HTMLDivElement>(null);
  function jump(top: number) {
    site.current?.scrollTo({
      top,
      behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "instant" : "smooth",
    });
  }
  function view(mine: boolean) {
    setPlan(mine);
    if (mine && saved.length) setDay(Math.floor(saved[0] / 3));
    jump(hero.current?.offsetHeight ?? 0);
  }
  return (
    <div className="site" tabIndex={0} aria-label="折页设计节首页" ref={site}>
      <div className="top">
        <button className="brand" onClick={() => jump(0)}>
          Offset®
        </button>
        <button onClick={() => view(false)}>日程</button>
        <button className={"mine" + (plan ? " on" : "")} onClick={() => view(true)}>
          我的行程 {saved.length}
        </button>
      </div>
      <div className="hero" ref={hero}>
        <div className="emblem">
          <Drawing n={n} />
        </div>
        <div className="word">
          Off<span>set</span>
        </div>
        <div className="event">
          <b>折页设计节</b>
          <span>上海　10.16 — 17</span>
        </div>
        <button className="jump" onClick={() => view(false)}>
          探索日程 <ArrowDown />
        </button>
      </div>
      <div className="contents">
        <div className="program">
          <div className="headline">{plan ? "我的行程" : "节日日程"}</div>
          <div className="days">
            {["10.16", "10.17"].map((v, j) => (
              <button
                key={j}
                aria-pressed={j === day}
                onClick={() => {
                  setDay(j);
                  setOpen(-1);
                }}
              >
                {v}
              </button>
            ))}
          </div>
          {events.map(([time], k) => {
            const key = day * 3 + k,
              t = events[(day + k) % 3],
              has = saved.includes(key);
            return plan && !has ? null : (
              <div className="line" key={key}>
                <button
                  className="talk"
                  aria-expanded={open === key}
                  onClick={() => setOpen(open === key ? -1 : key)}
                >
                  <small>{time}</small>
                  <b>{t[1]}</b>
                  <span>{t[2]}</span>
                  {open === key ? <Minus /> : <Plus />}
                </button>
                <button
                  className="reserve"
                  aria-label={has ? "移出行程" : "加入行程"}
                  onClick={() => setSaved(has ? saved.filter((v) => v !== key) : saved.concat(key))}
                >
                  {has ? <Check /> : <Bookmark />}
                </button>
                {open === key && (
                  <p>
                    {t[3]}　{t[4]}
                  </p>
                )}
              </div>
            );
          })}
          {plan && !saved.some((k) => Math.floor(k / 3) === day) && (
            <button className="empty" onClick={() => view(false)}>
              这天还没有安排，去选一场 ↗
            </button>
          )}
        </div>
        <div className="info">
          <b>现场指南</b>
          <p>
            上海 · 西岸艺术中心
            <br />
            10:00 开放入场　18:00 闭馆
          </p>
          <button className="up" onClick={() => jump(0)}>
            回到顶部 ↑
          </button>
        </div>
      </div>
    </div>
  );
}
function Library({ n }: { n: number }) {
  const [filter, setFilter] = useState(0),
    [liked, setLiked] = useState([1, 4]),
    [open, setOpen] = useState(-1),
    [focus, setFocus] = useState(2);
  const ids = names.map((_, i) => i).filter((i) => !filter || liked.includes(i)),
    f = ids.includes(focus) ? focus : ids[0];
  const star = (i: number) => (
    <button
      className="fav"
      aria-label={(liked.includes(i) ? "取消收藏" : "收藏") + names[i]}
      aria-pressed={liked.includes(i)}
      onClick={() => setLiked(liked.includes(i) ? liked.filter((x) => x !== i) : liked.concat(i))}
    >
      <Bookmark />
    </button>
  );
  const nav = (
    <>
      <div className="brandmark">✳　Folio</div>
      <div className="tabs">
        {["全部", "收藏"].map((v, j) => (
          <button key={v} aria-pressed={filter === j} onClick={() => setFilter(j)}>
            {j ? <Bookmark /> : <Grid2X2 />}
            {v}
            <small>{j ? liked.length : names.length}</small>
          </button>
        ))}
      </div>
    </>
  );
  return (
    <div className="library">
      {open >= 0 ? (
        <div
          className="details"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setOpen(-1);
            }
          }}
        >
          <button autoFocus className="exit" aria-label="关闭作品" onClick={() => setOpen(-1)}>
            <X />
          </button>
          <Poster n={open} />
          <div>
            <button aria-label="上一张" onClick={() => setOpen((open + 5) % 6)}>
              <ChevronLeft />
            </button>
            <b>{names[open]}</b>
            {star(open)}
            <button aria-label="下一张" onClick={() => setOpen((open + 1) % 6)}>
              <ChevronRight />
            </button>
          </div>
        </div>
      ) : (
        <>
          {n === 0 ? <aside>{nav}</aside> : nav}
          <div className="files">
            <div className="titlebar">
              设计节海报 <small>2026</small>
            </div>
            {!ids.length ? (
              <button className="empty" onClick={() => setFilter(0)}>
                浏览全部作品 ↗
              </button>
            ) : (
              <>
                {n === 1 && (
                  <div className="stage">
                    <button className="big" aria-label={"打开" + names[f]} onClick={() => setOpen(f)}>
                      <Poster key={f} n={f} />
                    </button>
                    <div>
                      <strong>{names[f]}</strong>
                      <small>A{(f % 2) + 2}　/　PDF</small>
                      {star(f)}
                      <button aria-label="打开作品" onClick={() => setOpen(f)}>
                        <Maximize />
                      </button>
                    </div>
                  </div>
                )}
                <div className="filegrid">
                  {ids.map((i) => (
                    <div key={i} className={"file" + (f === i ? " focus" : "")}>
                      <button
                        data-view={i}
                        aria-label={"查看 " + names[i]}
                        onClick={() => (n === 1 && i !== f ? setFocus(i) : setOpen(i))}
                      >
                        <Poster n={i} />
                        <span>{names[i]}</span>
                        <small>A{(i % 2) + 2}　/　PDF</small>
                      </button>
                      {n !== 1 && star(i)}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
export const Comparison = createContext({ round: 0, slow: false });
function Save({ n }: { n: number }) {
  const [manual, setManual] = useState<boolean>(),
    { round, slow } = useContext(Comparison);
  const button = useRef<HTMLButtonElement>(null);
  const [last, record] = useState(round);
  if (last !== round) {
    record(round);
    setManual(undefined);
  }
  const on = manual ?? round % 2 === 1;
  const previous = useRef({ round, on });
  useEffect(() => {
    const b = button.current;
    if (!b || (previous.current.round === round && previous.current.on === on)) return;
    previous.current = { round, on };
    const inner = b.querySelector<HTMLElement>(".motion")!,
      label = inner.querySelector("span")!,
      sym = inner.querySelector("svg")!;
    const i = n,
      reduce = matchMedia("(prefers-reduced-motion: reduce)");

    if (reduce.matches) return;
    b.getAnimations({ subtree: true }).forEach((a) => a.cancel());
    let opt = { duration: slow ? 1260 : 420, easing: "cubic-bezier(.2,.76,.24,1)" };
    if (i === 0) {
      b.animate(
        [{ transform: "scaleX(1)" }, { transform: "scaleX(.82)", offset: 0.22 }, { transform: "scaleX(1)" }],
        opt,
      );
      inner.animate(
        [
          { transform: "translateY(160%)" },
          { transform: "translateY(-10%)", offset: 0.7 },
          { transform: "none" },
        ],
        opt,
      );
      sym.animate([{ rotate: "-45deg" }, { rotate: "0deg" }], opt);
    } else if (i === 1) {
      b.querySelector("i")!.animate(
        [{ clipPath: "circle(0% at 25% 50%)" }, { clipPath: "circle(105% at 25% 50%)" }],
        opt,
      );
      inner.animate([{ scale: 0.82 }, { scale: 1.06, offset: 0.6 }, { scale: 1 }], opt);
    } else {
      sym.animate(
        [
          { transform: "translate(1.9em,-1.6em) rotate(58deg)", opacity: 0 },
          { transform: "translate(-.16em,.15em) rotate(-14deg)", opacity: 1, offset: 0.66 },
          { transform: "none" },
        ],
        opt,
      );
      label.animate(
        [
          { transform: "translateX(-.9em)", opacity: 0 },
          { transform: "none", opacity: 1 },
        ],
        opt,
      );
    }
  }, [n, on, round, slow]);
  return (
    <div className="markdemo">
      <div className="clip">
        <Poster n={3} />
        <div className="caption">
          <div>
            <b>Signal</b>
            <small>Offset　/　04</small>
          </div>
          <button ref={button} aria-pressed={on} className="save" onClick={() => setManual(!on)}>
            <i />
            <span className="motion">
              <Bookmark />
              <span>{on ? "已收藏" : "收藏"}</span>
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
const format = (t: number) =>
  String(Math.floor(t / 60)).padStart(2, "0") + ":" + String(Math.floor(t % 60)).padStart(2, "0");
const tag = (title: string, meta: string) => (
  <div className="tag">
    <b>{title}</b>
    <em>{meta}</em>
  </div>
);
function Wave({ player }: { player: Player }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const time = useRef(player.time);
  time.current = player.time;
  const track = player.track,
    duration = player.duration,
    playing = player.active === "spectrum";
  useEffect(() => {
    const node = canvas.current,
      c = node?.getContext("2d");
    if (!node || !c) return;
    const reduce = matchMedia("(prefers-reduced-motion:reduce)");
    let frame = 0,
      last = -100;
    function draw(now: number) {
      if (!node || !c) return;
      if (playing && !reduce.matches) frame = requestAnimationFrame(draw);
      if (now - last < 33) return;
      last = now;
      const w = node.width,
        h = node.height,
        phase = now * 0.0008;
      c.clearRect(0, 0, w, h);
      const levels = peaks[track],
        pos = Math.min(1, time.current / duration) * (levels.length - 1),
        base = Math.floor(pos),
        level =
          0.66 +
          (0.4 * (levels[base] + ((levels[base + 1] ?? levels[base]) - levels[base]) * (pos - base))) / 100;
      c.globalCompositeOperation = "lighter";
      for (let j = 0; j < 94; j++) {
        let f = j / 93;
        c.beginPath();
        for (let x = 0; x <= w; x += 5) {
          let t = x / w,
            env = Math.sin(Math.PI * t) ** 1.12;
          let y =
            260 +
            env *
              level *
              (155 * Math.sin(t * 6.8 + f * 3 + phase + track * 2) +
                58 * Math.cos(t * 12 - f * 5 - phase * 0.75) +
                33 * Math.sin(t * 17 + f * 2 + phase));
          c.lineTo(x, y);
        }
        c.strokeStyle = "hsla(" + (173 + f * 102 + track * 27) + ",90%,65%,.35)";
        c.lineWidth = 1.5;
        c.stroke();
      }
    }

    function refresh() {
      cancelAnimationFrame(frame);
      last = -100;
      draw(performance.now());
    }
    refresh();
    reduce.addEventListener("change", refresh);
    return () => {
      cancelAnimationFrame(frame);
      reduce.removeEventListener("change", refresh);
    };
  }, [track, duration, playing]);
  return <canvas width="900" height="530" ref={canvas} />;
}
function Deck({ n, player: p, id }: { n: number; player: Player; id: string }) {
  const wheel = (
    <div className="dial wheel">
      {seq(6, (j) => (
        <i key={j} style={{ rotate: j * 60 + "deg" }} />
      ))}
    </div>
  );
  return (
    <>
      {n === 0 ? (
        <>
          {tag("Forma", "STEREO　33 ⅓")}
          <div className="dial disc">
            <i />
          </div>
          <div className="sleeve">
            <b>Forma</b>
            {seq(18, (j) => (
              <i key={j} style={{ translate: "0 " + j * 1.95 + "cqw" }} />
            ))}
          </div>
        </>
      ) : n === 1 ? (
        <>
          {tag("FLUX", "VISUAL　/　01")}
          <Wave player={p} />
        </>
      ) : (
        <>
          {tag("REVO", "R—02　●　STEREO")}
          <div className="tape">
            {wheel}
            {wheel}
          </div>
        </>
      )}
      <div className="track">
        <strong>{p.title}</strong>
        <small>
          <span className="elapsed">{format(p.time)}</span> / {format(p.duration)}
        </small>
      </div>
      <input
        type="range"
        step=".1"
        aria-label="播放进度"
        value={p.time}
        max={p.duration}
        onChange={(e) => p.seek(+e.target.value)}
        style={{ "--progress": (100 * p.time) / p.duration + "%" } as CSSProperties}
      />
      <div className="controls">
        <button aria-label="上一首" onClick={() => p.toggle(id, -1)}>
          <SkipBack />
        </button>
        <button className="play" aria-label={p.active === id ? "暂停" : "播放"} onClick={() => p.toggle(id)}>
          {p.active === id ? <Pause /> : <Play />}
        </button>
        <button aria-label="下一首" onClick={() => p.toggle(id, 1)}>
          <SkipForward />
        </button>
      </div>
    </>
  );
}
function Clock({ n }: { n: number }) {
  const [seconds, set] = useState(1500),
    [until, run] = useState(0);
  useEffect(() => {
    if (!until) return;
    const t = setInterval(() => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      set(left);
      if (!left) run(0);
    }, 200);
    return () => clearInterval(t);
  }, [until]);
  const text = format(seconds);
  return (
    <>
      {n === 0 ? (
        <>
          {tag("Index", "PRECISION　01")}
          <div className="dial face">
            {seq(60, (j) => (
              <i key={j} className={j % 5 ? "" : "major"} style={{ rotate: j * 6 + "deg" }} />
            ))}
            <div className="time">{text}</div>
            <span className="hand" style={{ rotate: -seconds * 6 + "deg" }} />
          </div>
        </>
      ) : n === 1 ? (
        <>
          {tag("Tempo.", "SPLIT　/　02")}
          <div className="flip">
            {[...text].map((d, i) => (i === 2 ? <span key={i}>:</span> : <b key={i + "-" + d}>{d}</b>))}
          </div>
        </>
      ) : (
        <>
          {tag("Ellipse", "ORBIT　03")}
          <div className="orbit">
            {seq(17, (j) => (
              <i key={j} style={{ "--r": (j ? j * 10 : -seconds * 6) + "deg" } as CSSProperties}>
                {!j && <b />}
              </i>
            ))}
            <div className="time">{text}</div>
          </div>
        </>
      )}
      <div className="controls">
        <button
          className="reset"
          aria-label="重置"
          onClick={() => {
            set(1500);
            run(0);
          }}
        >
          <RotateCcw />
        </button>
        <button
          className="play"
          aria-label={until ? "暂停" : "开始"}
          onClick={() => {
            if (!seconds) set(1500);
            run(until ? 0 : Date.now() + (seconds || 1500) * 1000);
          }}
        >
          {until ? <Pause /> : <Play />}
        </button>
        <button
          disabled={seconds >= 5940}
          aria-label="增加一分钟"
          onClick={() => {
            set(seconds + 60);
            if (until) run(until + 60000);
          }}
        >
          +1
        </button>
      </div>
    </>
  );
}
function Light({ n }: { n: number }) {
  const [level, set] = useState(74),
    [on, toggle] = useState(true);
  const value = on ? level : 0;
  const flip = () => {
    toggle(!on);
    if (!level) set(74);
  };
  return (
    <div className={"light c" + n + (on ? "" : " off")} style={{ "--v": value / 100 } as CSSProperties}>
      {[tag("Washi", "01　/　紙"), tag("Prism", "02　/　硝子"), tag("Rosso", "03　/　漆")][n]}
      <div className="halo" />
      <button className="lamp" aria-label="灯具开关" aria-pressed={on} onClick={flip}>
        {[
          ["stand", "paper", "cap"],
          ["base", "tube"],
          ["foot", "dome"],
        ][n].map((v) => (
          <i key={v} className={v} />
        ))}
      </button>
      <div className="panel">
        <button aria-label="开关" aria-pressed={on} onClick={flip}>
          <Power />
        </button>
        <input
          aria-label="亮度"
          type="range"
          value={value}
          style={{ "--progress": value + "%" } as CSSProperties}
          onChange={(e) => {
            set(+e.target.value);
            toggle(!!+e.target.value);
          }}
        />
        <output>{value}%</output>
      </div>
    </div>
  );
}
export function Artwork({ piece, option, player }: { piece: Piece; option: Option; player: Player }) {
  const { collection: k, variant: n } = piece;
  const prefix = { site: "a", folio: "b", saves: "c", clocks: "b", decks: "a", lights: "c" }[k];
  return (
    <div className={"taste-piece " + (["site", "folio", "saves"].includes(k) ? "interfaces" : "objects")}>
      <div
        className={
          "art " +
          prefix +
          n +
          (k === "clocks" ? " counter" : "") +
          (player.active === option.id || k === "clocks" ? " playing" : "")
        }
        data-piece={option.id}
        data-palette={option.color}
        data-font={option.style ?? option.id}
      >
        {k === "site" ? (
          <Website n={n} />
        ) : k === "folio" ? (
          <Library n={n} />
        ) : k === "saves" ? (
          <Save n={n} />
        ) : k === "decks" ? (
          <Deck n={n} id={option.id} player={player} />
        ) : k === "clocks" ? (
          <Clock n={n} />
        ) : (
          <Light n={n} />
        )}
      </div>
    </div>
  );
}
