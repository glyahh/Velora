import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { reportFailure } from "@/components/studio/StudioNotice";
import { readSetting, setting, type DraftSlot } from "./catalog";
import { draftMetadata, type AgentTurn } from "./AgentConversation";
import type { Annotation } from "./AgentAnnotations";
import { previewReferences, type LinkedReference, type Reference } from "./reference";
import { resource, taskUrls } from "./resourceLinks";
import type { Card } from "./DraftDeck";

export type Version = { parentId?: string; edits?: import("./nativeAgent").Edit[]; summary?: string; html: string; brief: string; id: string; number: number; operation?: "generated" | "edited" };
export const newSlot = (): DraftSlot => `draft:${crypto.randomUUID()}`;
type Inputs = {
  point?: number;
  captured?: {id:string; image:string};
  includeFrame?: boolean;
  attachmentVersions?: Record<string, string>;
  attachments?: DraftSlot[];
  frameSelections?: Record<string, number[]>;
  brief: string;
  reference?: Reference;
  linkReferences: LinkedReference[];
  linkTask?: import("./resourceLinks").LinkTask;
};
export type Draft = Inputs & {
  unassignedReference?: { reference: Reference; selected?: number[] };
  revision?: number;
  selectedVersionId?: string;
  inactiveInputs?: Record<string, Inputs>;
  upload?: boolean;
  gallery?: { id: string; variant?: string; cover?: string };
  modified?: number;
  name: string;
  versions: Version[];
  branchTip?: string;
  turns: AgentTurn[];
  annotations?: Record<string, Annotation[]>;
  original?: string;
  mode: "new" | "tweak";
};
export const blank = (): Draft => ({ name: "", mode: "new", versions: [], turns: [], brief: "", linkReferences: [] });

export function selectedVersion(draft: Draft) {
  return draft.selectedVersionId === undefined ? draft.versions.at(-1)
    : draft.versions.find(version => version.id === draft.selectedVersionId);
}

export function switchBase(draft: Draft, id: string, initial?: Inputs): Draft {
  const current = selectedVersion(draft);
  if (!current || id === current.id) return draft;
  const { brief, attachments, attachmentVersions, frameSelections, reference, linkReferences, linkTask } = draft;
  const inputs = { ...draft.inactiveInputs, [current.id]: {
    point:draft.point, captured:draft.captured, includeFrame:draft.includeFrame,
    brief, attachments, attachmentVersions, frameSelections, reference, linkReferences, linkTask,
  } };
  const next = initial ?? (Object.hasOwn(inputs, id) ? inputs[id] : undefined);
  delete inputs[id];
  return { ...draft, inactiveInputs: inputs, selectedVersionId: id, brief: next?.brief ?? "",
    point:next?.point, captured:next?.captured, includeFrame:next?.includeFrame,
    attachments: next?.attachments, attachmentVersions: next?.attachmentVersions,
    frameSelections: next?.frameSelections, reference: next?.reference,
    linkReferences: next?.linkReferences ?? [], linkTask: next?.linkTask };
}

function unwrapDraft(text: string | null): Draft {
  if (!text) return blank();
  const obj = JSON.parse(text);
  if (
    !Array.isArray(obj?.versions) ||
    (obj.name !== undefined && typeof obj.name !== "string") ||
    (obj.brief !== undefined && typeof obj.brief !== "string") ||
    (obj.attachments !== undefined && !Array.isArray(obj.attachments)) ||
    (obj.reference && !Array.isArray(obj.reference.frames)) ||
    (obj.unassignedReference !== undefined &&
      (!Array.isArray(obj.unassignedReference?.reference?.frames) ||
       !Array.isArray(obj.unassignedReference.reference.times))) ||
    (obj.linkReferences !== undefined && !Array.isArray(obj.linkReferences)) ||
    !obj.versions.every((v: Version) => typeof v.html === "string" && typeof v.id === "string")
  )
    throw new Error("草稿读取失败");
  const versions: Version[] = obj.versions.map((v: Version, i: number) => ({
    ...v, brief: typeof v.brief === "string" ? v.brief : "", number: Number.isInteger(v.number) && v.number > 0 ? v.number : i + 1,
  }));
  const turns: AgentTurn[] = Array.isArray(obj.turns) ? obj.turns.map((turn: AgentTurn) =>
    turn.result.state === "running" ? { ...turn, result: { state: "interrupted" } } : turn)
    : versions.filter((v) => v.operation === "generated").map((v) => ({
      id: v.id, brief: v.brief, steps: ["pack"],
      result: { state: "ready", versionId: v.id, number: v.number, summary: draftMetadata(v.html).summary },
    }));
  const draft: Draft = { ...blank(), ...obj, versions, turns };
  if (new Set(versions.map(v => v.id)).size !== versions.length ||
      (draft.selectedVersionId !== undefined && !selectedVersion(draft))) throw Error("草稿版本无效");
  draft.selectedVersionId = selectedVersion(draft)?.id;
  const urls = taskUrls(draft.linkTask);
  if (obj.linkReferences === undefined && draft.reference && urls.length && !draft.gallery &&
      (urls.length > 1 || !draft.reference.url || resource(draft.reference.url)?.key === resource(urls[0])?.key)) {
    // Old drafts stored a link's media or an undifferentiated bundle in the primary reference.
    // Only a single link gives those saved frames and their selections an owner.
    const { current, ...other } = draft.frameSelections ?? {};
    if (urls.length === 1) {
      draft.linkReferences = [{ url: urls[0], reference: draft.reference, selected: current }];
    } else {
      // Keep ambiguous media outside every send path until the author chooses it.
      draft.unassignedReference = { reference: draft.reference, selected: current };
    }
    draft.reference = undefined;
    draft.frameSelections = other;
  }
  draft.linkReferences = draft.linkReferences.filter(link => urls.includes(link?.url) &&
    Array.isArray(link.reference?.frames) && Array.isArray(link.reference.times));
  return draft;
}

const revisions = new Map<DraftSlot, number>();
let saveQueue = Promise.resolve();
function enqueue<T>(write: () => Promise<T>, alert = true) {
  const result = saveQueue.then(write);
  saveQueue = result.then(() => undefined, error => { if (alert) reportFailure("保存失败", error); });
  return result;
}

export function writePreference<T>(write: () => Promise<T>) {
  return enqueue(write, false);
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
  const reference = previewReferences(draft.reference, draft.linkReferences);
  return { key, name: draft.name || reference?.label || draft.turns[0]?.brief.slice(0, 30) || "未命名草稿",
    modified: draft.modified ?? 0, gallery: draft.gallery?.id, variant: draft.gallery?.variant,
    usable: !!(draft.versions.length || reference?.source || reference?.frames.length) };
}

export async function loadCard(key: DraftSlot): Promise<Card> {
  const text = await readSetting(key);
  if (!text) throw Error("草稿已不存在");
  return { key, draft: unwrapDraft(text) };
}

const composerPrefix = "\u001evelora-link:";

function serializeComposer(draft: Draft) {
  if (!draft.linkTask && !draft.attachments?.length && !draft.brief.startsWith(composerPrefix)) return draft.brief;
  return composerPrefix + JSON.stringify(draft);
}

export function restoreComposer(value: string | null): Draft {
  if (value?.startsWith(composerPrefix)) {
    try { return unwrapDraft(value.slice(composerPrefix.length)); }
    catch (error) { reportFailure("读取失败", error); }
  }
  return { ...blank(), brief: value ?? "" };
}

function isEmptyDraft(draft: Draft) {
  return !draft.versions.length && !draft.turns.length && !draft.reference &&
    !draft.unassignedReference && !draft.linkReferences.some(link => link.reference.frames.length);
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
      if (isEmptyDraft(draft)) {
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
  stopReferenceRead: () => void,
  visibleAttachments = draft.attachments,
) {
  const [cards, setCards] = useState<Card[]>([]);
  const empty = isEmptyDraft(draft);
  const [directory, setDirectory] = useState<DirectoryEntry[]>([]);
  const [requestedPage, setPage] = useState(0);
  const pages = Math.ceil(directory.length / 3);
  const page = Math.min(requestedPage, Math.max(0, pages - 1));
  const visible = directory.slice(page * 3, page * 3 + 3);
  const pageCards = visible.flatMap(entry => cards.filter(card => card.key === entry.key));
  const needed = new Set([...(empty ? visible.map(entry => entry.key) : []), ...(visibleAttachments ?? [])]);
  const missing = Array.from(needed).filter(key => directory.some(entry => entry.key === key)
    && !cards.some(card => card.key === key));
  // Keep only the open draft, visible previews and explicitly selected attachments.
  useEffect(() => {
    if (cards.some(card => card.key !== slot && !needed.has(card.key))) {
      setCards(previous => previous.filter(card => card.key === slot || needed.has(card.key)));
    }
  }, [cards, page, directory, visibleAttachments, empty, slot]);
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
    const flushBeforeLeave = () => {
      stopReferenceRead();
      return flush();
    };
    beforeLeave.current = flushBeforeLeave;
    const closing = isTauri() ? getCurrentWindow().onCloseRequested(async event => {
      if (!await flushBeforeLeave()) event.preventDefault();
    }) : undefined;
    return () => {
      beforeLeave.current = null;
      clearTimeout(timer.current);
      void closing?.then(stop => stop()).catch(error => reportFailure("保存失败", error));
    };
  }, [beforeLeave, stopReferenceRead]);
  function persist(key: DraftSlot, next: Draft | null, briefOnly = false) {
    return enqueue(async () => {
      const revision = Math.max(next?.revision ?? 0, revisions.get(key) ?? 0) + 1;
      if (briefOnly && next && isTauri()) {
        if (new Blob([next.brief]).size > 8 * 1024 * 1024) throw new RangeError("输入超过 8 MB");
        await invoke("save_draft_brief", { key, brief: next.brief, revision });
      } else {
        const value = next ? JSON.stringify({ ...next, revision, modified: Date.now() }) : "";
        if (new Blob([value]).size > 64 * 1024 * 1024) throw new RangeError("草稿超过 64 MB，原稿已保留");
        await setting(key, value);
      }
      if (next) revisions.set(key, revision);
      else revisions.delete(key);
      setDirectory(previous => {
        const others = previous.filter(entry => entry.key !== key);
        return next ? [describe(key, next), ...others] : others;
      });
      setPage(0);
      setCards(previous => {
        const others = previous.filter(card => card.key !== key);
        return next ? [{ key, draft: { ...next, revision } }, ...others] : others;
      });
    });
  }
  useLayoutEffect(() => {
    if (!changed) return;
    const saved = cards.find(card => card.key === slot)?.draft;
    const briefOnly = typing.current && saved !== undefined &&
      (Object.keys({ ...saved, ...draft }) as (keyof Draft)[]).every(key => key === "brief" || key === "revision" || draft[key] === saved[key]);
    unsaved.current = empty
      ? () => enqueue(() => setting("composer", serializeComposer(draft)))
      : () => persist(slot, draft, briefOnly);
    clearTimeout(timer.current);
    if (typing.current) timer.current = window.setTimeout(writeLatest, 250);
    else void writeLatest();
    typing.current = false;
  }, [draft, changed, slot, empty]);

  return { cards, setCards, pageCards, page, pages, setPage, directory, setDirectory,
    loadingReferences: !!visibleAttachments?.some(key => missing.includes(key)), empty, persist, flush, typing, overflow, discardOverflow, discardWarning: () => setOverflow(false) };
}
