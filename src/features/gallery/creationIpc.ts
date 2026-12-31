// Velora 0.5 desktop contract. Importing this file never starts a request.
import { Channel, invoke } from "@tauri-apps/api/core";

export type Base = { slot: string; versionId: string; sourceSha256: string; rootSha256: string };
export type Note = { revision: string | null; text: string; enabled: boolean };
export type Snapshot = { base: Base | null; personal: Note; project: Note | null };
export type Change = { expected: string | null; text: string; enabled: boolean } & (
  | { scope: "personal"; base?: null }
  | { scope: "project"; base: Base }
);
export type Grant = { replay?: Base; base?: Base | null; project?: string | null; personal?: string | null };
export type Materials = { source: string; examples: string };
export type Board = { width: number; height: number; extraHeight?: number };
export type Action = {
  kind: "click" | "hover" | "drag" | "scroll" | "type" | "key" | "wait" | "stop";
  x?: number; y?: number; toX?: number; toY?: number; dy?: number; ms?: number;
  target?: string; expected?: string; key?: string; text?: string;
};
export type Finding =
  | "empty" | "unverified" | "partialControl" | "horizontalOverflow" | "croppedPicture"
  | "overlap" | "caption" | "missingResult" | "missedAction" | "changedTarget"
  | "lostContent" | "unverifiedCorrection";
export type View = {
  width: number; height: number; board: boolean; raisedFrom: number | null;
  extraX: number; extraY: number; cutButtons: number; findings: Finding[];
  actions: { step: number; received: boolean; expectedResult: "observed" | "missed" | "unknown" | null }[];
};
export type Inspection = {
  sha256: string; previewSource: string | null; views: View[]; usable: boolean; error: string | null;
};
export type Check = Inspection & { id: string; unresolved: Finding[] };
export type Attempt = Inspection & {
  tag: "study1" | "study2" | "draft" | "revision" | "local";
  study: boolean; html: string; note: string;
};
export type Event = { id: string } & (
  | { phase: "draft" | "finish" | "review" | "baseline" | "correcting"; detail: null }
  | { phase: "testing"; detail: { tag: Attempt["tag"] } }
  | { phase: "attempt"; detail: Attempt }
);
type Scope = "fresh" | "edit" | "rebuild";
type CallStep = "draft" | "finish" | "review";
export type Delivery = {
  id: string; scope: Scope; baseSha256: string | null;
  status: "answer" | "ready" | "pending" | "unchanged" | "failed";
  selected: "draft" | "revision" | "local" | null; reason: string; unresolved: Finding[];
  attempts: Attempt[]; elapsedMs: number;
  calls: {step: CallStep; images: number; ok: boolean; elapsedMs: number}[];
  usage: {step: CallStep; frames: number; input: number | null; cached: number | null;
    output: number | null; estimate: number | null; billed: number | null}[];
};
export type Request = Materials & {
  id: string; provider: "native" | "codex" | "claude" | "gemini" | "antigravity"
    | "cloud" | "local" | "opencode" | "cursor" | "custom";
  model: string; port: number; brief: string; images: string[];
  referenceSource?: string; hasReference?: boolean; continuity?: Grant | null;
  effort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent" | null;
  command?: string | null;
};
export type Native = { endpoint: string; useKey: boolean; history: ""; repair?: null };
export type Options = { board: Board; keepVisible?: string[] } & (
  | { scope: "fresh"; baseSha256?: null }
  | { scope: "edit" | "rebuild"; baseSha256: string }
) & (
  | {review:"direct"; maxCalls:1; shareFrames:false}
  | {review:"auto" | "inspect"; maxCalls:2; shareFrames:boolean}
  | {review:"study"; scope:"fresh"; maxCalls:2; shareFrames:boolean}
);
export type ExportRequest = {versionId:string; sourceSha256:string; html:string; name:string; signature?:string};
export type ExportReceipt = { versionId:string; sourceSha256:string; sha256:string; bytes:number; path:string };

export const readContinuity = (slot:string | null = null) => invoke<Snapshot>("read_continuity",{slot});
export const saveContinuity = (change:Change) => invoke<Note>("save_continuity",{change});
export const prepareContinuity = (grant:Grant) => invoke<Materials>("prepare_continuity",{grant});
export const checkArtwork = (id:string,html:string,board:Board,actions:Action[] = []) =>
  invoke<Check>("check_artwork",{id,html,board,actions});
export const cancelGeneration = (id:string) => invoke<void>("cancel_generation",{id});
export const exportArtwork = (request:ExportRequest) => invoke<ExportReceipt>("export_artwork",{request});
export function createArtwork(request:Request,options:Options,native:Native|null,receive:(event:Event)=>void) {
  const onEvent = new Channel<Event>();
  onEvent.onmessage=receive;
  return invoke<Delivery>("create_artwork",{request,options,native,onEvent});
}
export async function sha256(html:string):Promise<string>{
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(html));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}
