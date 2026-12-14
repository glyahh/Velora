import { useEffect, useRef, useState } from "react";
import { Contrast, RotateCcw, X } from "lucide-react";
import { reportFailure } from "@/components/studio/FailureNotice";
import { readSetting, setting } from "../catalog";
import { axes, Sample } from "./samples";
import { answer, count, current, newSession, parseSession, result, type Session } from "./session";
import "./taste.css";

export const stylePresets = [
  { id: "swiss", name: "瑞士排版", art: 4, instruction: "用清晰的网格、左对齐和字号对比建立层次，强调色只标记重点。" },
  { id: "minimal", name: "极简留白", art: 5, instruction: "精简装饰，增加呼吸空间，让内容和主要操作一眼可见。" },
  { id: "glass", name: "柔光玻璃", art: 6, instruction: "用半透明材质、柔和高光和背景模糊区分层次，保持文字清晰。" },
  { id: "pixel", name: "像素艺术", art: 7, instruction: "用统一的像素网格、有限色板和清晰阶梯边缘表现图形与动效。" },
] as const;
export type StyleId = typeof stylePresets[number]["id"];
type Profile = { completed: Session | null; pending: Session | null; styles?: StyleId[] };
const empty: Profile = { completed: null, pending: null };

function restore(text: string): Profile {
  const record = JSON.parse(text);
  const completed = parseSession(record.completed);
  const pending = parseSession(record.pending);
  if ((record.completed !== null && (!completed || current(completed))) ||
      (record.pending !== null && (!pending || !current(pending)))) throw Error("审美记录格式无效");
  const selected: unknown[] = Array.isArray(record.styles) ? record.styles : [];
  const styles = stylePresets.filter(s => selected.includes(s.id)).map(s => s.id);
  return { completed, pending, styles };
}

function preferences(session: Session) {
  return result(session).preferences.map(({ axis, positive }) =>
    axes[axis][positive ? "high" : "low"]);
}

export function useTaste() {
  const [profile, setProfile] = useState<Profile>();
  const [invite, setInvite] = useState(false);
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let active = true;
    readSetting("taste").then(async text => {
      if (!active) return;
      if (text === null) await setting("taste", JSON.stringify(empty));
      if (!active) return;
      setProfile(text === null ? empty : restore(text));
      setInvite(text === null);
    }).catch(error => {
      if (active) reportFailure("读取失败", String(error));
    });
    return () => { active = false; };
  }, []);

  async function save(next: Profile) {
    if (lock.current) return false;
    lock.current = true;
    setSaving(true);
    try {
      const styles = next.styles ?? profile?.styles;
      const saved = { ...next, styles: styles?.length ? styles : undefined };
      await setting("taste", JSON.stringify(saved));
      setProfile(saved);
      return true;
    } catch (error) {
      reportFailure("保存失败", String(error));
      return false;
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  const summary = profile?.completed && preferences(profile.completed).join("、");
  return {
    profile, saving, save, invite,
    styles: stylePresets.filter(s => profile?.styles?.includes(s.id)),
    dismiss: () => setInvite(false),
    hint: summary ? "审美倾向（当前要求和手动偏好优先）：" + summary : "",
  };
}

export function TasteInvite({ open, dismiss }: { open: () => void; dismiss: () => void }) {
  return <div className="taste-invite">
    <button type="button" onClick={open}><Contrast size={16} />审美测试</button>
    <button type="button" onClick={dismiss} aria-label="跳过审美测试" title="跳过"><X size={15} /></button>
  </div>;
}

function Pair({ session, vote }: { session: Session; vote: (next: Session) => void }) {
  const [replay, setReplay] = useState(0);
  const trial = current(session)!;
  const motion = trial.axis < 3;
  const manual = motion && !replay && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const index = count(session);
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    row.current?.focus({ preventScroll: true });
  }, []);
  return <>
    <div ref={row} className="taste-row" tabIndex={-1}>
      <span aria-live="polite">{index + 1} / {session.trials.length}</span>
      {motion && <button type="button" onClick={() => setReplay(replay + 1)}
        aria-label={manual ? "播放动效" : "重播动效"}><RotateCcw size={15} />{manual ? "播放" : "重播"}</button>}
    </div>
    <div className="taste-pair">
      {(["left", "right"] as const).map((side, i) =>
        <button type="button" key={side} disabled={manual}
          aria-label={i ? "更喜欢第二幅" : "更喜欢第一幅"}
          onClick={() => vote(answer(session, side))}>

            <Sample axis={trial.axis} scene={trial.scene} positive={i ? !trial.leftPositive : trial.leftPositive} replay={replay} />
        </button>)}
    </div>
    <div className="taste-actions">
      <button disabled={manual} onClick={() => vote(answer(session, "tie"))}>都喜欢</button>
      <button disabled={manual} onClick={() => vote(answer(session, "neither"))}>都不喜欢</button>
      <button onClick={() => vote(answer(session, "skip"))}>跳过</button>
    </div>
  </>;
}

export function TastePanel({ taste }: { taste: ReturnType<typeof useTaste> }) {
  const [confirm, setConfirm] = useState(false);
  const { profile, saving, save } = taste;
  const [first] = useState(newSession);
  if (!profile) return null;
  const { completed, pending } = profile;
  const round = pending ?? (completed ? null : first);
  const stats = completed && result(completed);
  return <fieldset className="taste-panel" disabled={saving}>
    {confirm ? <div className="taste-actions">
      <button onClick={() => setConfirm(false)}>取消</button>
      <button className="studio-btn-primary" onClick={async () => {
        await save(empty);
        setConfirm(false);
      }}>确认清除审美记录</button>
    </div> : <>
      {round ? <Pair key={count(round)} session={round} vote={next =>
        void save(current(next) ? { completed, pending: next } : { completed: next, pending: null })} />
        : completed && stats && <>
          <div className="taste-summary">
            {preferences(completed).map(label => <span key={label}>{label}</span>)}
            {!stats.preferences.length && <span>暂无稳定偏好</span>}
          </div>
          <div className="taste-row">
            <span>验证题有明确选择 {stats.decisive} / 20</span>
            <span>{stats.predicted ? "预测命中 " + stats.correct + " / " + stats.predicted : "暂无可验证预测"}</span>
          </div>
          <button className="studio-btn-primary" onClick={() => save({ completed, pending: newSession() })}>重新测试</button>
        </>}
      {(pending || completed) && <button className="taste-clear" onClick={() => setConfirm(true)}>清除记录</button>}
    </>}
  </fieldset>;
}
