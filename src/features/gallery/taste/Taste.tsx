import { creationBrief, referenceKey, confirmedText, restoreStudy, type Study } from "./adaptive";
import { compileTasteContext, restoreTasteState, type TasteState } from "./engine";
import { useEffect, useMemo, useRef, useState } from "react";
import { reportFailure } from "@/components/studio/StudioNotice";
import { readSetting, setting } from "../catalog";
import { current, parseSession, type Session } from "./session";

export const stylePresets = [
  {
    id: "swiss",
    name: "瑞士排版",
    art: 4,
    instruction: "用清晰的网格、左对齐和字号对比建立层次，强调色只标记重点。",
  },
  {
    id: "minimal",
    name: "极简留白",
    art: 5,
    instruction: "精简装饰，增加呼吸空间，让内容和主要操作一眼可见。",
  },
  {
    id: "glass",
    name: "柔光玻璃",
    art: 6,
    instruction: "用半透明材质、柔和高光和背景模糊区分层次，保持文字清晰。",
  },
  {
    id: "pixel",
    name: "像素艺术",
    art: 7,
    instruction: "用统一的像素网格、有限色板和清晰阶梯边缘表现图形与动效。",
  },
] as const;
export type StyleId = (typeof stylePresets)[number]["id"];
type Profile = {
  adaptive?: Study;
  engine?: TasteState;
  completed: Session | null;
  pending: Session | null;
  styles?: StyleId[];
};
const empty: Profile = { completed: null, pending: null };

function restore(text: string): Profile {
  const record = JSON.parse(text);
  const completed = parseSession(record.completed);

  const selected: unknown[] = Array.isArray(record.styles) ? record.styles : [];
  const styles = stylePresets.filter((s) => selected.includes(s.id)).map((s) => s.id);
  return {
    completed: completed && !current(completed) ? completed : null,
    pending: null,
    styles,
    adaptive: record.adaptive === undefined ? undefined : restoreStudy(record.adaptive),
    engine: restoreTasteState(record.engine),
  };
}

// Show typography only. No photograph, artwork or product from the quiz enters a generation.
export async function loadPlate(key: string) {
  const sample = document.createElement("canvas");
  sample.width = 320;
  sample.height = 120;
  const ctx = sample.getContext("2d");
  if (!ctx) throw Error("无法创建字样");
  const ids = key.split("-");
  const size = ids.includes("calm") ? 32 : ids.includes("bold") ? 60 : 48;
  const face = ids.includes("serif") ? "Georgia, SimSun, serif" : "Arial, Microsoft YaHei, sans-serif";
  ctx.fillStyle = "#eeeeee";
  ctx.fillRect(0, 0, sample.width, sample.height);
  ctx.fillStyle = "#242424";
  ctx.font = "500 " + size + "px " + face;
  ctx.fillText("Aa  形  01", 16, 68, 288);
  ctx.font = "16px Arial, sans-serif";
  ctx.fillText("a  b  c  d  e   ·   1  2  3  4  5", 18, 100);
  return sample.toDataURL("image/jpeg", 0.9);
}

export function useTaste(brief = "") {
  const [profile, setProfile] = useState<Profile>();
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    let active = true;
    readSetting("taste")
      .then((text) => {
        if (!active) return;
        setProfile(text === null ? empty : restore(text));
      })
      .catch((error) => {
        if (active) reportFailure("读取失败", String(error));
      });
    return () => {
      active = false;
    };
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

  const study = profile?.adaptive;
  const manual = !!profile?.styles?.length;
  const { visual, creation } = useMemo(() => {
    const eligible =
      study &&
      (study.confirmed.length || Object.values(study.memory).some((e) => typeof e.choice === "object"));
    if (!eligible && !profile?.completed) return { visual: undefined, creation: "" };
    return {
      visual: eligible && !manual ? referenceKey(study) : undefined,
      creation: creationBrief(study, manual),
    };
  }, [study, profile?.completed, manual]);
  const summary = useMemo(() => {
    if (!brief.trim() || (creation && brief.startsWith(creation))) return "";
    const parts: string[] = [];
    const compiled = profile?.engine ? compileTasteContext(profile.engine, { brief }) : undefined;
    if (compiled?.compiledText) parts.push(compiled.compiledText);
    if (study && !manual && !compiled?.sandbox.sandboxed) {
      const legacy = confirmedText(study, brief);
      if (legacy) parts.push("跨场景比较线索，仅供取舍，服从本次要求：" + legacy);
    }
    return parts.join("\n");
  }, [brief, creation, study, manual, profile?.engine]);
  return {
    profile,
    saving,
    save,
    visual,
    creation,
    styles: stylePresets.filter((s) => profile?.styles?.includes(s.id)),
    hint: summary,
  };
}
