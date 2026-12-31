import { resource } from "./resourceLinks";
import { Channel, invoke } from "@tauri-apps/api/core";
import { decode } from "./packages";
import { imageData } from "./LibraryTools";

export interface Reference {
  label: string;
  url?: string;
  frames: string[];
  times: number[];
  source?: string;
}

export type LinkedReference = {
  url: string;
  reference: Reference;
  selected?: number[];
};

export function previewReferences(manual: Reference | undefined, linked: readonly LinkedReference[]): Reference | undefined {
  const references = [...(manual ? [manual] : []), ...linked.map(link => link.reference)];
  if (references.length < 2) return references[0];
  return {
    label: references.map(ref => ref.label).join(" · "),
    frames: references.flatMap(ref => ref.frames),
    times: references.flatMap(ref => ref.times),
    source: references.flatMap(ref => ref.source ? [ref.source] : []).join("\n\n") || undefined,
  };
}

export function linkedFrameIndices(link: LinkedReference, count: number) {
  const available = link.reference.frames.length;
  if (Array.isArray(link.selected)) {
    const selected = [...new Set(link.selected.filter(index => Number.isInteger(index) && index >= 0 && index < available))];
    if (selected.length) return selected;
  }
  const limit = Math.min(available, Math.max(1, Math.floor(10 / count)));
  return Array.from({ length: limit }, (_, index) => Math.round(index * (available - 1) / Math.max(1, limit - 1)));
}

function renderImage(image: CanvasImageSource, width: number, height: number, rect?: DOMRect) {
  if (!width || !height) throw new Error("画面为空");
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1200 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法读取画面");
  if (rect) ctx.drawImage(image, rect.x, rect.y, width, height, 0, 0, canvas.width, canvas.height);
  else ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.91);
}
export async function captureFrame(node: HTMLIFrameElement) {
  const rect = node.getBoundingClientRect();
  const size = { width: innerWidth, height: innerHeight };
  if (rect.top < 0 || rect.left < 0 || rect.bottom > size.height + 1 || rect.right > size.width + 1)
    throw new Error("请先把完整画面滚入窗口");
  const image = new Image();
  image.src = await invoke<string>("capture_studio");
  await image.decode();
  if (!node.isConnected) throw new Error("预览已关闭");
  const x = image.naturalWidth / size.width,
    y = image.naturalHeight / size.height;
  const crop = new DOMRect(rect.left * x, rect.top * y, rect.width * x, rect.height * y);
  return renderImage(image, crop.width, crop.height, crop);
}

function untilAbort<T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function videoFrames(file: File, signal?: AbortSignal) {
  const video = document.createElement("video");
  const url = URL.createObjectURL(file);
  try {
    video.muted = true;
    video.preload = "auto";
    const wait = (event: string) =>
      new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(failed, 10000);
        function finish() {
          clearTimeout(timeout);
          video.removeEventListener(event, ready);
          video.removeEventListener("error", failed);
          signal?.removeEventListener("abort", stopped);
        }
        function ready() {
          finish();
          resolve();
        }
        function failed() {
          finish();
          reject(new Error("无法解码视频，请上传 MP4 或 WebM 片段"));
        }
        function stopped() {
          finish();
          reject(signal?.reason);
        }
        video.addEventListener(event, ready);
        video.addEventListener("error", failed);
        signal?.addEventListener("abort", stopped, { once: true });
        if (signal?.aborted) stopped();
      });
    const loaded = wait("loadeddata");
    video.src = url;
    await loaded;
    if (!Number.isFinite(video.duration)) throw new Error("请提供有确定长度的片段");
    // Keep both endpoints and the largest visual change from each interval.
    const small = document.createElement("canvas");
    small.width = 32;
    small.height = 18;
    const ctx = small.getContext("2d", {willReadFrequently:true});
    if (!ctx) throw Error("无法读取画面");
    const samples = Math.min(20, Math.max(2, Math.ceil(video.duration * 24)));
    const candidates: {time:number; image:string; difference:number}[] = [];
    let previous: Uint8ClampedArray | undefined;
    for (let i = 0; i < samples; i++) {
      const time = Math.max(0, video.duration - 0.03) * i / (samples - 1);
      if (i && time === 0) break;
      if (i) {
        const done = wait("seeked");
        video.currentTime = time;
        await done;
      }
      ctx.drawImage(video,0,0,32,18);
      const data = ctx.getImageData(0,0,32,18).data;
      let difference = 0;
      if (previous) for (let j=0;j<data.length;j++) difference += Math.abs(data[j] - previous[j]);
      previous = data;
      const slot = samples <= 8 ? i : i === 0 ? 0 : i === samples - 1 ? 7 : 1 + Math.floor((i - 1) * 6 / (samples - 2));
      if (!candidates[slot] || difference > candidates[slot].difference) {
        candidates[slot] = {time:Math.round(video.currentTime * 1000),
          image:renderImage(video,video.videoWidth,video.videoHeight),difference};
      }
    }
    const selected = candidates.filter(Boolean);
    return { times:selected.map(frame => frame.time), frames:selected.map(frame => frame.image) };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}
async function gifFrames(file: File, signal?: AbortSignal) {
  const data = await untilAbort(file.arrayBuffer(), signal);
  const decoder = new ImageDecoder({ type: file.type, data });
  try {
    await untilAbort(decoder.tracks.ready, signal);
    const count = decoder.tracks.selectedTrack?.frameCount ?? 0;
    if (!count) throw Error("GIF 没有可读取的画面");
    const frames: string[] = [], times: number[] = [];
    const samples = Math.min(8, count);
    for (let i = 0; i < samples; i++) {
      const frameIndex = Math.round(i * (count - 1) / Math.max(1, samples - 1));
      const { image } = await untilAbort(decoder.decode({ frameIndex }), signal);
      try {
        frames.push(renderImage(image, image.displayWidth, image.displayHeight));
        times.push(Math.round(image.timestamp / 1000));
      } finally { image.close(); }
    }
    return { frames, times };
  } finally { decoder.close(); }
}

export async function referenceFromFile(file: File, signal?: AbortSignal): Promise<Reference> {
  signal?.throwIfAborted();
  if (file.size > 64 * 1024 * 1024) throw new Error("请选择 64 MB 以内的片段");
  const label = file.name;
  if (file.type.startsWith("video/")) return { label, ...(await videoFrames(file, signal)) };
  if (file.type.startsWith("image/")) {
    if (file.type === "image/gif" && typeof ImageDecoder !== "undefined")
      return { label, ...(await gifFrames(file, signal)) };
    const image = new Image();
    image.src = await untilAbort(imageData(file), signal);
    await untilAbort(image.decode(), signal);
    const times = [0],
      frames = [renderImage(image, image.naturalWidth, image.naturalHeight)];
    if (file.type === "image/gif") {
      const start = performance.now();
      for (let i = 1; i < 8; i++) {
        await untilAbort(new Promise(resolve => setTimeout(resolve, 180)), signal);
        frames.push(renderImage(image, image.naturalWidth, image.naturalHeight));
        times.push(Math.round(performance.now() - start));
      }
    }
    return { label, frames, times };
  }
  if (file.size > 1024 * 1024) throw new Error("请选取 1 MB 内的源代码");
  return { label, frames: [], times: [], source: await untilAbort(file.text(), signal) };
}

async function downloadReference(url: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const ready = new Channel<null>();
  let registered = false;
  function cancel() {
    if (registered) void invoke("cancel_generation", { id }).catch(() => undefined);
  }
  ready.onmessage = () => {
    registered = true;
    // An abort can arrive before the native command has registered its handle.
    if (signal.aborted) cancel();
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await untilAbort(invoke<{ mime: string; bytes: string }>("load_reference", { id, ready, url }), signal);
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

async function referenceFromUrl(url: string, signal: AbortSignal) {
  const result = await downloadReference(url, signal);
  const ref = await referenceFromFile(
    new File([new Uint8Array(decode(result.bytes))], new URL(url).hostname, { type: result.mime }),
    signal,
  );
  return { ...ref, url };
}

export async function compactFrame(source: string) {
  const image = new Image();
  image.src = source;
  await image.decode();
  return renderImage(image, image.naturalWidth, image.naturalHeight);
}

type TweetMedia = {
  type?: string;
  media_url_https?: string;
  video_info?: {variants?: {url?: string; bitrate?: number; content_type?: string}[]};
};

// Only use public embed media, without session cookies or login credentials.
export async function creativeReference(url: string, signal: AbortSignal): Promise<Reference> {
  const page = new URL(url);
  const post=resource(url)?.post;
  if (!post) return referenceFromUrl(url, signal);
  // The public embed parameter is derived solely from the post ID, not a user credential.
  const token=(Number(post)/1e15*Math.PI).toString(6).replace(/[0.]/g,"");
  const embed = "https://cdn.syndication.twimg.com/tweet-result?id="+post+"&lang=en&token="+token;
  const result = await downloadReference(embed, signal);
  const tweet = JSON.parse(new TextDecoder().decode(decode(result.bytes))) as {mediaDetails?:TweetMedia[]};
  const media = tweet.mediaDetails ?? [];
  const video = media.find(entry => entry.video_info);
  const variants = video?.video_info?.variants?.filter(v => v.content_type === "video/mp4" &&
    v.url?.startsWith("https://video.twimg.com/")).sort((a,b) => (b.bitrate ?? 0) - (a.bitrate ?? 0)) ?? [];
  const clip = variants.find(v => (v.bitrate ?? 0) <= 2500000) ?? variants.at(-1);
  const photo = media.find(entry => entry.type === "photo")?.media_url_https;
  const source = clip?.url ?? (photo?.startsWith("https://pbs.twimg.com/") ? photo : undefined);
  if (!source) throw Error("帖子中的媒体无法读取，请补充截图或视频");
  return { ...await referenceFromUrl(source, signal), url, label:page.hostname };
}
