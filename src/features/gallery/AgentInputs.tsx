import { useState } from "react";
import { X } from "lucide-react";
import type { Reference } from "./reference";

type Preference = { text: string; enabled: boolean };

export function readPreferences(value: string): Preference[] {
  const entries: unknown = JSON.parse(value);
  if (!Array.isArray(entries)) throw Error("制作偏好格式无效");
  return entries.map(entry => {
    if (typeof entry === "string") return { text: entry, enabled: true };
    if (typeof entry?.text === "string" && typeof entry.enabled === "boolean") return entry;
    throw Error("制作偏好格式无效");
  });
}

export function encodePreferences(entries: Preference[]) {
  return JSON.stringify(entries.map(entry => entry.enabled ? entry.text : entry));
}

export function PreferenceEditor({ initial, save }: {
  initial: Preference[];
  save: (entries: Preference[]) => Promise<void>;
}) {
  const [entries, setEntries] = useState(initial);
  const [saving, setSaving] = useState(false);
  return <form onSubmit={async event => {
    event.preventDefault();
    const lines = String(new FormData(event.currentTarget).get("preferences")).split("\n")
      .map(text => text.trim()).filter(Boolean);
    setSaving(true);
    try {
      await save([...entries, ...lines.map(text => ({ text, enabled: true }))]);
    } finally { setSaving(false); }
  }}>
    {entries.map(({ text, enabled }, i) => (
      <div key={i} className="agent-preference">
        <label className="check-label">
          <input type="checkbox" checked={enabled} disabled={saving}
            onChange={() => setEntries(entries.map((entry, j) => j === i ? { text, enabled: !enabled } : entry))}/>
          <span data-studio-content="user">{text}</span>
        </label>
        <button type="button" aria-label={"删除偏好 " + text} disabled={saving}
          onClick={() => setEntries(entries.filter((_, j) => i !== j))}><X size={16}/></button>
      </div>
    ))}
    <textarea name="preferences" aria-label="制作偏好" placeholder="每行一条新偏好" rows={4} disabled={saving}/>
    <button disabled={saving} className="studio-btn-primary">保存偏好</button>
  </form>;
}

type FrameAction =
  | { selected?: number[]; change: (indices: number[]) => void }
  | { point: number; preview: (index: number) => void };

export function FramePicker({ reference, ...action }: { reference: Reference } & FrameAction) {
  const preview = "preview" in action;
  const indices = preview ? [action.point] : action.selected ?? reference.frames.map((_, i) => i);
  return <div className="agent-frame-picker" role="group" aria-label={preview ? "选择对照帧" : reference.label}>
    {reference.frames.map((frame, i) => {
      const on = indices.includes(i);
      return <button type="button" key={i} aria-pressed={on} disabled={!preview && on && indices.length === 1}
        onClick={() => preview ? action.preview(i) : action.change(on ? indices.filter(x => x !== i) : [...indices, i])}>
        <img src={frame} alt={"第 " + (i + 1) + " 帧"}/>
        {(reference.times[i] / 1000).toFixed(2)}s
      </button>;
    })}
  </div>;
}
