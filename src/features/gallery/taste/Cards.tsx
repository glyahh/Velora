import { useEffect, useRef, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { Check, Pause, Play, Plus, SkipBack, SkipForward, X } from "lucide-react";
import { reportFailure } from "@/components/studio/StudioNotice";
import type { Option } from "./adaptive";
import { Artwork } from "./Pieces";
import { peaks } from "./tracks";
import { invoke } from "@tauri-apps/api/core";
const songs = ["Low Tide","Daybreak","Overland"].map(name=>({name,image:"",data:""}));
export async function loadLocalSongs(){
  const read=(name:string)=>invoke<string>("local_art",{name});
  const media = await Promise.all(songs.map((_,i) =>
    Promise.all([read([9,7,16][i]+".jpg"),read(i+".mp3")])));
  if (media.some(([image,data]) => !image || !data)) throw Error("缺少本机试听素材");
  media.forEach(([image,data],i) => Object.assign(songs[i], { image, data }));
}

export function usePlayer() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [track, setTrack] = useState(0);
  const [time, setTime] = useState(0);
  const [active, setActive] = useState("");
  function release() {
    const el = audio.current;
    if (!el) return;
    audio.current = null;
    el.pause();
    URL.revokeObjectURL(el.src);
  }
  useEffect(() => release, []);
  function prepare(index: number) {
    if (audio.current && index === track) return audio.current;
    if (!songs[index].data) {
      reportFailure("预览失败", "找不到本机音频素材");
      return;
    }
    release();
    const data = atob(songs[index].data.split(",")[1]);
    const bytes = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
    const el = new Audio(URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" })));
    audio.current = el;
    el.loop = true;
    el.ontimeupdate = () => {
      if (audio.current === el) setTime(el.currentTime);
    };
    return el;
  }
  function toggle(id: string, offset = 0) {
    const index = (track + offset + songs.length) % songs.length;
    const el = prepare(index);
    if (!el) return;
    if (offset) {
      setTime(0);
      setTrack(index);
    }
    if ((!offset && id === active) || (offset && !active)) {
      el.pause();
      setActive("");
      return;
    }
    setActive(id);
    el.play().catch((error) => {
      if (audio.current === el && error.name !== "AbortError") {
        setActive("");
        reportFailure("预览失败", String(error));
      }
    });
  }
  function seek(value: number) {
    const el = prepare(track);
    if (!el) return;
    el.currentTime = value;
    setTime(value);
  }
  return {
    active,
    time,
    track,
    toggle,
    seek,
    title: songs[track].name,
    duration: audio.current?.duration || 24,
  };
}

function Player({ option, player }: { option: Option; player: ReturnType<typeof usePlayer> }) {
  const [style, color] = option.id.includes("-")
    ? option.id.split("-")
    : [option.style ?? option.id, option.color ?? option.id];
  const wave = style === "wave",
    { active, time, track, toggle, seek } = player,
    playing = active === option.id;
  const song = songs[track];
  return (
    <div
      className={[
        "demo music",
        wave ? "digital" : "analog",
        color === "dark" ? "night" : "day",
        playing ? "playing" : "",
      ].join(" ")}
      style={{ "--pic": song.image ? 'url("' + song.image + '")' : "linear-gradient(130deg,#493834,#bb6854 45%,#201e24 46%,#6e4843)", "--done": (time / 24) * 100 + "%" } as CSSProperties}
    >
      <div className="topline row">
        <span>Forma.</span>
        <span>STEREO　 /　 0{track + 1}</span>
      </div>
      <div className="deck">
        {!wave && (
          <div className="disc">
            <i>FORMA</i>
          </div>
        )}
        <div className="sleeve">
          {song.name.split(" ")[0]}
          <br />
          {song.name.split(" ")[1]}
          <small>V / 0{track + 1}</small>
        </div>
      </div>
      <div className="meta">
        <div className="track">{song.name}</div>
        <div className="artist">Aria Vale</div>
      </div>
      {song.data ? <div className="transport">
        <button aria-label="上一首" onClick={() => toggle(option.id, -1)}>
          <SkipBack />
        </button>
        <button className="play" aria-label={playing ? "暂停" : "播放"} onClick={() => toggle(option.id)}>
          {playing ? <Pause /> : <Play />}
        </button>
        <button aria-label="下一首" onClick={() => toggle(option.id, 1)}>
          <SkipForward />
        </button>
      </div> : <div className="transport">本机暂无试听音频</div>}
      <div className="timeline">
        <span className="elapsed">0:{String(Math.floor(time)).padStart(2, "0")}</span>
        {wave && (
          <div className="wave">
            {peaks[track].map((height, i) => (
              <i key={i} style={{ height: height + "%" }} />
            ))}
          </div>
        )}
        <input
          type="range"
          aria-label="播放位置"
          disabled={!song.data}
          min="0"
          max="23.99"
          step=".01"
          value={time}
          onChange={(e) => seek(+e.target.value)}
        />
        <span>0:24</span>
      </div>
    </div>
  );
}

type Task = { id: number; name: string; done: boolean };
function Desk({
  option,
  tasks,
  setTasks,
}: {
  option: Option;
  tasks: Task[];
  setTasks: Dispatch<SetStateAction<Task[]>>;
}) {
  const layout = option.layout ?? option.id;
  const [filter, setFilter] = useState(0);
  const [draft, setDraft] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const nav = (
    <nav className={layout === "sidebar" ? "" : "tabs"}>
      {["全部", "待办", "已完成"].map((name, i) => (
        <button key={name} aria-pressed={filter === i} onClick={() => setFilter(i)}>
          {name}
        </button>
      ))}
    </nav>
  );
  function update(id: number, patch: Partial<Task>) {
    setTasks((rows) => rows.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }
  return (
    <div
      className={
        "demo desk " +
        (layout === "tabs" ? "flat" : layout) +
        (option.id === "dark" || option.color === "dark" ? " night" : "")
      }
    >
      <div className="window">
        {layout === "sidebar" && (
          <aside>
            <div className="dots">
              <i />
              <i />
              <i />
            </div>
            {nav}
          </aside>
        )}
        <section>
          <div className="row">
            <h2>工作清单</h2>
            <small>
              {tasks.filter((t) => t.done).length} / {tasks.length}
            </small>
          </div>
          {layout !== "sidebar" && nav}
          <div className="tasks" ref={list}>
            {tasks
              .filter((t) => !filter || t.done === (filter === 2))
              .map((t) => (
                <div key={t.id} className={"item" + (t.done ? " done" : "")}>
                  <button
                    className="tick"
                    role="checkbox"
                    aria-checked={t.done}
                    aria-label="完成任务"
                    onClick={() => update(t.id, { done: !t.done })}
                  >
                    {t.done && <Check />}
                  </button>
                  <input
                    aria-label="编辑任务"
                    value={t.name}
                    maxLength={45}
                    onChange={(e) => update(t.id, { name: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur();
                    }}
                  />
                  <button
                    aria-label="删除任务"
                    onClick={() => setTasks((rows) => rows.filter((row) => row.id !== t.id))}
                  >
                    <X />
                  </button>
                </div>
              ))}
          </div>
          <form
            className="add"
            onSubmit={(e) => {
              e.preventDefault();
              if (!draft.trim()) return;
              setTasks((rows) => [{ id: (rows[0]?.id ?? 0) + 1, name: draft.trim(), done: false }, ...rows]);
              setDraft("");
              setFilter(0);
              list.current?.scrollTo(0, 0);
            }}
          >
            <input
              aria-label="新任务"
              placeholder="添加任务"
              maxLength={45}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <button aria-label="添加">
              <Plus />
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}

function TypeStudy({ option }: { option: Option }) {
  return (
    <div className={"demo " + option.type + " " + option.id.replace("-", " ")}>
      <div className="jacket">
        {option.type === "reader" ? (
          <>
            <div className="issue">ESSAY　　 03</div>
            <h2>Sunday Letters</h2>
            <div className="text">
              午后，窗外的树影斜落在书页上。
              <br />
              我沿着河边散步，看晚风吹过桥面。
            </div>
          </>
        ) : (
          <>
            <div className="issue">VOL. 06　/　作品集</div>
            <h2>
              Soft
              <br />
              Form
            </h2>
            <div className="end">物 体 与 光</div>
            <div className="cut">
              {Array.from({ length: 24 }, (_, i) => (
                <i key={i} style={{ rotate: i * 7.5 + "deg" }} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
export function useSamples() {
  const player = usePlayer();
  const [tasks, setTasks] = useState<Task[]>([
    { id: 3, name: "整理展览海报", done: false },
    { id: 2, name: "确认印刷样张", done: false },
    { id: 1, name: "更新作品集", done: true },
  ]);
  const [project, setProject] = useState<Task[]>([
    { id: 3, name: "录制开场白", done: false },
    { id: 2, name: "剪辑采访", done: false },
    { id: 1, name: "整理音轨", done: true },
  ]);
  return (option: Option) => {
    if (option.piece) return <Artwork piece={option.piece} option={option} player={player} />;
    switch (option.type) {
      case "desk":
        return (
          <Desk
            option={option}
            tasks={option.project ? project : tasks}
            setTasks={option.project ? setProject : setTasks}
          />
        );
      case "music":
        return <Player option={option} player={player} />;
      default:
        return <TypeStudy option={option} />;
    }
  };
}
