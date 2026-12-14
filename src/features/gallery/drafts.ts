import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { reportFailure } from "@/components/studio/FailureNotice";
import { readSetting, setting, type DraftSlot } from "./catalog";
import { draftMetadata, type AgentTurn } from "./AgentConversation";
import type { Annotation } from "./AgentAnnotations";
import type { Reference } from "./reference";
import type { Card } from "./DraftDeck";

export type Version = { html: string; brief: string; id: string; number: number; operation?: "generated" | "edited" };
export const newSlot = (): DraftSlot => `draft:${crypto.randomUUID()}`;
export type Draft = {
  upload?: boolean;
  gallery?: { id: string; variant?: string; cover?: string };
  modified?: number;
  attachments?: DraftSlot[];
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
    ...v, number: Number.isInteger(v.number) && v.number > 0 ? v.number : i + 1,
  }));
  const turns: AgentTurn[] = Array.isArray(obj.turns) ? obj.turns.map((turn: AgentTurn) =>
    turn.result.state === "running" ? { ...turn, result: { state: "interrupted" } } : turn)
    : versions.filter((v) => v.operation === "generated").map((v) => ({
      id: v.id, brief: v.brief, activity: [],
      result: { state: "ready", versionId: v.id, number: v.number, summary: draftMetadata(v.html).summary },
    }));
  return { ...blank(), ...obj, versions, turns };
}

// Serialize writes across Agent unmounts. Keep a rejected task visible to its caller.
let pendingSave = Promise.resolve();
function enqueue(write: () => Promise<void>) {
  const task = pendingSave.then(write);
  pendingSave = task.catch(error => reportFailure("保存失败", error));
  return task;
}

export function savePreference(key: "agent" | "composer", value: string) {
  void enqueue(() => setting(key, value));
}

export async function readDeck() {
  await pendingSave;
  const [keys, brief] = await Promise.all([readSetting("deck"), readSetting("composer")]);
  const ids: DraftSlot[] = JSON.parse(keys || "[]");
  const results = await Promise.allSettled((["draft", ...ids] as DraftSlot[]).map(async key => {
    if (key !== "draft" && !/^draft:[0-9a-f-]{36}$/.test(key)) throw Error("草稿编号无效");
    const draft = unwrapDraft(await readSetting(key));
    return { key, draft };
  }));
  const loadedCards: Card[] = [];
  let available = false;
  let initialBrief = brief ?? "";
  for (const result of results) {
    if (result.status === "rejected") {
      reportFailure("读取失败", result.reason);
      continue;
    }
    const { key, draft } = result.value;
    if (key === "draft" && !draft.versions.length && !draft.turns.length && !draft.reference) {
      available = true;
      initialBrief = brief ?? draft.brief;
    } else loadedCards.push(result.value);
  }
  loadedCards.sort((a,b) => (b.draft.modified ?? 0) - (a.draft.modified ?? 0));
  return { cards: loadedCards, brief: initialBrief, slot: available ? "draft" as const : newSlot() };
}

export function useDraftStorage(
  draft: Draft, slot: DraftSlot, changed: boolean,
  beforeLeave: RefObject<(() => Promise<boolean>) | null>,
) {
  const [cards, setCards] = useState<Card[]>([]);
  const empty = !draft.versions.length && !draft.turns.length && !draft.reference;
  const typing = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const unsaved = useRef<(() => Promise<void>) | null>(null);

  async function writeLatest() {
    clearTimeout(timer.current);
    const write = unsaved.current;
    if (!write) return true;
    try {
      await write();
      if (unsaved.current === write) unsaved.current = null;
      return !unsaved.current;
    } catch {
      // Each queued write reports its own error. Keep the edit available for retry.
      return false;
    }
  }
  async function flush() {
    clearTimeout(timer.current);
    await pendingSave;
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
  function persist(key: DraftSlot, next: Draft | null) {
    const value = next ? JSON.stringify({ ...next, modified: Date.now() }) : "";
    return enqueue(async () => {
      if (new Blob([value]).size > 8 * 1024 * 1024) throw Error("草稿超过 8 MB，原稿已保留");
      await setting(key, value);
      setCards(previous => {
        const others = previous.filter(card => card.key !== key);
        return next ? [{ key, draft: next }, ...others] : others;
      });
    });
  }
  useLayoutEffect(() => {
    if (!changed) return;
    unsaved.current = empty
      ? () => enqueue(() => setting("composer", draft.brief))
      : () => persist(slot, draft);
    clearTimeout(timer.current);
    if (typing.current) timer.current = window.setTimeout(writeLatest, 250);
    else void writeLatest();
    typing.current = false;
  }, [draft, changed, slot, empty]);

  return { cards, setCards, empty, persist, flush, typing };
}
