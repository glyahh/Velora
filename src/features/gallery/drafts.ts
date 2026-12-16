import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { reportFailure } from "@/components/studio/StudioNotice";
import { readSetting, setting, type DraftSlot } from "./catalog";
import { draftMetadata, type AgentTurn } from "./AgentConversation";
import type { Annotation } from "./AgentAnnotations";
import type { Reference } from "./reference";
import type { Card } from "./DraftDeck";

export type Version = { summary?: string; html: string; brief: string; id: string; number: number; operation?: "generated" | "edited" };
export const newSlot = (): DraftSlot => `draft:${crypto.randomUUID()}`;
export type Draft = {
  linkTask?: import("./resourceLinks").LinkTask;
  upload?: boolean;
  gallery?: { id: string; variant?: string; cover?: string };
  modified?: number;
  attachments?: DraftSlot[];
  frameSelections?: Record<string, number[]>;
  name: string;
  versions: Version[];
  turns: AgentTurn[];
  annotations?: Record<string, Annotation[]>;
  reference?: Reference;
  original?: string;
  mode: "new" | "tweak";
  brief: string;
};
export const blank = (): Draft => ({ name: "", mode: "new", versions: [], turns: [], brief: "" });

function unwrapDraft(text: string | null): Draft {
  if (!text) return blank();
  const obj = JSON.parse(text);
  if (
    !Array.isArray(obj?.versions) ||
    (obj.name !== undefined && typeof obj.name !== "string") ||
    (obj.brief !== undefined && typeof obj.brief !== "string") ||
    (obj.attachments !== undefined && !Array.isArray(obj.attachments)) ||
    (obj.reference && !Array.isArray(obj.reference.frames)) ||
    !obj.versions.every((v: Version) => typeof v.html === "string" && typeof v.id === "string")
  )
    throw new Error("草稿读取失败");
  const versions: Version[] = obj.versions.map((v: Version, i: number) => ({
    ...v, brief: typeof v.brief === "string" ? v.brief : "", number: Number.isInteger(v.number) && v.number > 0 ? v.number : i + 1,
  }));
  const turns: AgentTurn[] = Array.isArray(obj.turns) ? obj.turns.map((turn: AgentTurn) =>
    turn.result.state === "running" ? { ...turn, result: { state: "interrupted" } } : turn)
    : versions.filter((v) => v.operation === "generated").map((v) => ({
      id: v.id, brief: v.brief, activity: [],
      result: { state: "ready", versionId: v.id, number: v.number, summary: draftMetadata(v.html).summary },
    }));
  return { ...blank(), ...obj, versions, turns };
}

let saveQueue = Promise.resolve();
function enqueue(write: () => Promise<void>) {
  const result = saveQueue.then(write);
  saveQueue = result.catch(error => reportFailure("保存失败", error));
  return result;
}

export function savePreference(key: "agent" | "composer", value: string) {
  void enqueue(() => setting(key, value));
}

type DirectoryEntry = {
  key: DraftSlot;
  name: string;
  modified: number;
  gallery?: string;
  variant?: string;
  usable: boolean;
};
type StoredEntry = {
  key: DraftSlot;
  summary: {
    name: string; label: string; modified: number; version: number;
    frames: number; source: number; gallery?: string; variant?: string; empty: number;
  } | null;
};

function describe(key: DraftSlot, draft: Draft): DirectoryEntry {
  return { key, name: draft.name || draft.reference?.label || draft.turns[0]?.brief.slice(0, 30) || "未命名草稿",
    modified: draft.modified ?? 0, gallery: draft.gallery?.id, variant: draft.gallery?.variant,
    usable: !!(draft.versions.length || draft.reference?.source || draft.reference?.frames.length) };
}

export async function loadCard(key: DraftSlot): Promise<Card> {
  const text = await readSetting(key);
  if (!text) throw Error("草稿已不存在");
  return { key, draft: unwrapDraft(text) };
}

const composerPrefix = "\u001evelora-link:";

function serializeComposer(draft: Draft) {
  if (!draft.linkTask && !draft.brief.startsWith(composerPrefix)) return draft.brief;
  return composerPrefix + JSON.stringify(draft);
}

export function restoreComposer(value: string | null): Draft {
  if (value?.startsWith(composerPrefix)) {
    try { return unwrapDraft(value.slice(composerPrefix.length)); }
    catch (error) { reportFailure("读取失败", error); }
  }
  return { ...blank(), brief: value ?? "" };
}

export async function readDeck() {
  await saveQueue;
  const [keys, brief] = await Promise.all([readSetting("deck"), readSetting("composer")]);
  const result: DraftSlot[] | { entries: StoredEntry[] } = JSON.parse(keys || "[]");
  const entries: DirectoryEntry[] = [];
  const loaded: Card[] = [];
  let initial = restoreComposer(brief);
  const legacy = Array.isArray(result);
  let available = !legacy && !result.entries.some(entry => entry.key === "draft");
  if (legacy) {
    try {
      const draft = unwrapDraft(await readSetting("draft"));
      if (!draft.versions.length && !draft.turns.length && !draft.reference) {
        available = true;
        if (brief == null) initial = draft;
      } else {
        entries.push(describe("draft", draft));
        loaded.push({ key: "draft", draft });
      }
    } catch (error) { reportFailure("读取失败", error); }
    for (const key of result) {
      if (/^draft:[0-9a-f-]{36}$/.test(key)) entries.push({ key, name: "", modified: 0, usable: true });
    }
  } else {
    for (const { key, summary } of result.entries) {
      if (!summary || (key !== "draft" && !/^draft:[0-9a-f-]{36}$/.test(key)) ||
          typeof summary.name !== "string" || typeof summary.version !== "number") {
        reportFailure("读取失败", "草稿目录记录无效");
        continue;
      }
      if (key === "draft" && summary.empty) {
        try {
          const draft = unwrapDraft(await readSetting(key));
          if (brief == null) initial = draft;
          available = true;
        } catch (error) { reportFailure("读取失败", error); }
        continue;
      }
      entries.push({ key, name: summary.name.trim() || summary.label || "未命名草稿",
        modified: summary.modified, gallery: summary.gallery, variant: summary.variant ?? undefined,
        usable: !!(summary.version || summary.frames || summary.source) });
    }
  }
  entries.sort((a,b) => b.modified - a.modified);
  return { loaded, entries, initial, slot: available ? "draft" as const : newSlot() };
}

export function useDraftStorage(
  draft: Draft, slot: DraftSlot, changed: boolean,
  beforeLeave: RefObject<(() => Promise<boolean>) | null>,
) {
  const [cards, setCards] = useState<Card[]>([]);
  const empty = !draft.versions.length && !draft.turns.length && !draft.reference;
  const [directory, setDirectory] = useState<DirectoryEntry[]>([]);
  const [requestedPage, setPage] = useState(0);
  const pages = Math.ceil(directory.length / 3);
  const page = Math.min(requestedPage, Math.max(0, pages - 1));
  const visible = directory.slice(page * 3, page * 3 + 3);
  const pageCards = visible.flatMap(entry => cards.filter(card => card.key === entry.key));
  const needed = new Set([...(empty ? visible.map(entry => entry.key) : []), ...(draft.attachments ?? [])]);
  const missing = Array.from(needed).filter(key => directory.some(entry => entry.key === key)
    && !cards.some(card => card.key === key));
  // Keep only the open draft, visible previews and explicitly selected attachments.
  useEffect(() => {
    if (cards.some(card => card.key !== slot && !needed.has(card.key))) {
      setCards(previous => previous.filter(card => card.key === slot || needed.has(card.key)));
    }
  }, [cards, page, directory, draft.attachments, empty, slot]);
  const nextKey = missing[0];
  useEffect(() => {
    if (!nextKey) return;
    let active = true;
    void loadCard(nextKey).then(card => {
      if (!active) return;
      setCards(previous => previous.some(saved => saved.key === nextKey) ? previous : [...previous, card]);
      setDirectory(previous => previous.map(entry =>
        entry.key === nextKey && !entry.name ? describe(nextKey, card.draft) : entry));
    }).catch(error => {
      if (!active) return;
      reportFailure("读取失败", error);
      setDirectory(previous => previous.filter(entry => entry.key !== nextKey));
    });
    return () => { active = false; };
  }, [nextKey]);

  const typing = useRef(false);
  const [overflow, setOverflow] = useState(false);
  function discardOverflow() {
    clearTimeout(timer.current);
    unsaved.current = null;
    setOverflow(false);
  }
  const timer = useRef<number | undefined>(undefined);
  const unsaved = useRef<(() => Promise<void>) | null>(null);

  async function writeLatest() {
    clearTimeout(timer.current);
    const write = unsaved.current;
    if (!write) return true;
    try {
      await write();
      if (unsaved.current === write) discardOverflow();
      return !unsaved.current;
    } catch (error) {
      if (unsaved.current === write && error instanceof RangeError) setOverflow(true);
      return false;
    }
  }
  async function flush() {
    clearTimeout(timer.current);
    await saveQueue;
    if (await writeLatest()) return true;
    reportFailure("保存失败", "草稿尚未保存，暂未离开");
    return false;
  }
  useLayoutEffect(() => {
    beforeLeave.current = flush;
    const closing = isTauri() ? getCurrentWindow().onCloseRequested(async event => {
      if (!await flush()) event.preventDefault();
    }) : undefined;
    return () => {
      beforeLeave.current = null;
      clearTimeout(timer.current);
      void closing?.then(stop => stop()).catch(error => reportFailure("保存失败", error));
    };
  }, [beforeLeave]);
  function persist(key: DraftSlot, next: Draft | null, briefOnly = false) {
    return enqueue(async () => {
      if (briefOnly && next && isTauri()) {
        if (new Blob([next.brief]).size > 8 * 1024 * 1024) throw new RangeError("输入超过 8 MB");
        await invoke("save_draft_brief", { key, brief: next.brief });
      } else {
        const value = next ? JSON.stringify({ ...next, modified: Date.now() }) : "";
        if (new Blob([value]).size > 64 * 1024 * 1024) throw new RangeError("草稿超过 64 MB，原稿已保留");
        await setting(key, value);
      }
      setDirectory(previous => {
        const others = previous.filter(entry => entry.key !== key);
        return next ? [describe(key, next), ...others] : others;
      });
      setPage(0);
      setCards(previous => {
        const others = previous.filter(card => card.key !== key);
        return next ? [{ key, draft: next }, ...others] : others;
      });
    });
  }
  useLayoutEffect(() => {
    if (!changed) return;
    const saved = cards.find(card => card.key === slot)?.draft;
    const briefOnly = typing.current && saved !== undefined &&
      (Object.keys({ ...saved, ...draft }) as (keyof Draft)[]).every(key => key === "brief" || draft[key] === saved[key]);
    unsaved.current = empty
      ? () => enqueue(() => setting("composer", serializeComposer(draft)))
      : () => persist(slot, draft, briefOnly);
    clearTimeout(timer.current);
    if (typing.current) timer.current = window.setTimeout(writeLatest, 250);
    else void writeLatest();
    typing.current = false;
  }, [draft, changed, slot, empty]);

  return { cards, setCards, pageCards, page, pages, setPage, directory, setDirectory,
    loadingReferences: !!draft.attachments?.some(key => missing.includes(key)), empty, persist, flush, typing, overflow, discardOverflow, discardWarning: () => setOverflow(false) };
}
