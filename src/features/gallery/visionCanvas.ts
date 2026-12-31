import { invoke } from "@tauri-apps/api/core";
import { packHtml } from "./packages";
import { openDraftPreview, releasePreview } from "./preview";
import type { VisionAction } from "./vision";

type CanvasCommand =
  | { kind: "open"; url: string; width: number }
  | { kind: "capture" | "close" | "inspect" }
  | { kind: "act"; action: VisionAction };

// Own a separate ticket for the entire observation. Never capture the main window
// or operate on the user's visible, potentially edited draft.
export async function openVisionCanvas(html: string, signal: AbortSignal, width: number, reviewId: string) {
  signal.throwIfAborted();
  const files = await packHtml(html);
  signal.throwIfAborted();
  const ticket = await openDraftPreview(files);
  const send = (command: CanvasCommand) =>
    invoke<string[]>("vision_canvas", { session: ticket.session, command, reviewId, source: command.kind === "open" ? html : undefined });
  let closing: Promise<void> | undefined;
  function close() {
    signal.removeEventListener("abort", cancel);
    return closing ??= send({ kind: "close" }).then(() => undefined).finally(() => releasePreview(ticket));
  }
  function cancel() {
    void close().catch(() => undefined);
  }
  async function run(command: CanvasCommand) {
    signal.throwIfAborted();
    if (closing) throw new Error("作品观察已结束");
    const frames = await send(command);
    signal.throwIfAborted();
    if (closing) throw new Error("作品观察已结束");
    if (command.kind === "capture" || command.kind === "act") {
      for (const src of frames) {
        if (!/^data:image\/(png|jpeg|webp);base64,/.test(src)) throw Error("未获得作品画面");
        const image = new Image();
        image.src = src;
        await image.decode().catch(() => { throw Error("实拍画面损坏"); });
        signal.throwIfAborted();
      }
    }
    return frames;
  }
  try {
    signal.addEventListener("abort", cancel, { once: true });
    await run({ kind: "open", width, url: ticket.url });
    return {
      async inspect() {
        const [state] = await run({ kind: "inspect" });
        return state ? JSON.parse(state) : undefined;
      },
      async capture() {
        const [frame] = await run({ kind: "capture" });
        if (!frame) throw new Error("未获得作品画面");
        return frame;
      },
      act: (action: VisionAction) => run({ kind: "act", action }),
      close,
    };
  } catch (error) {
    await close().catch(() => undefined);
    throw error;
  }
}
