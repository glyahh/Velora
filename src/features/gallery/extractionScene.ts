import type { Mark } from "./extraction";

type SceneNode = [id: number, parent: number, tag: string, x: number, y: number, width: number, height: number, text: string, description: string];
type PixelMark = Mark & { hit: number[] };
export type Scene = { nodes: SceneNode[]; viewport: [number, number]; marks: PixelMark[] };

// Serialized into the sandboxed preview only. This function must remain self-contained.
export function installSceneProbe() {
  const ids = new WeakMap<Element, number>();
  let serial = 0;
  window.addEventListener("message", event => {
    if (event.source !== parent || event.data?.kind !== "studio:inspect" || !Array.isArray(event.data.marks)) return;
    const nodes: SceneNode[] = [];
    const visible = new Map<Element, number>();
    const cursor = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let limited = false;
    for (let node: Node | null = cursor.currentNode; node; node = cursor.nextNode()) {
      if (!(node instanceof Element)) continue;
      const el = node;
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
          rect.left < innerWidth && rect.top < innerHeight && el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
        if (nodes.length >= 500) { limited = true; break; }
        const id = ids.get(el) ?? ++serial;
        ids.set(el, id);
        visible.set(el, id);
        const text = Array.from(el.childNodes).filter(n => n.nodeType === Node.TEXT_NODE)
          .map(n => n.textContent).join(" ").trim().slice(0, 110);
        const desc = ["id", "class", "role", "aria-label", "aria-pressed", "aria-current", "title", "alt"]
          .filter(key => el.hasAttribute(key)).map(key => key + "=" + el.getAttribute(key)).join(" ").slice(0, 110);
        nodes.push([id, el.parentElement && visible.get(el.parentElement) || 0, el.localName,
          Math.round(rect.x), Math.round(rect.y), Math.max(1, Math.round(rect.width)), Math.max(1, Math.round(rect.height)), text, desc]);
      }
    }
    const hit = event.data.marks.map((p: Mark) => document.elementsFromPoint(p.x, p.y)
      .map(el => visible.get(el)).filter(Boolean).slice(0, 8));
    parent.postMessage({ kind: "studio:scene", token: event.data.token, nodes, hit, limited }, "*");
  });
}

function isNode(row: unknown): row is SceneNode {
  return Array.isArray(row) && row.length === 9 && row[0] > 0 &&
    [0,1,3,4,5,6].every(i => Number.isSafeInteger(row[i])) &&
    [2,7,8].every(i => typeof row[i] === "string" && row[i].length <= 110);
}

export function readScene(frame: HTMLIFrameElement, marks: Mark[], signal: AbortSignal) {
  signal.throwIfAborted();
  const token = crypto.randomUUID();
  const [width, height] = [frame.clientWidth, frame.clientHeight];
  const points = marks.map(m => ({
    x: Math.min(width - 1, Math.max(0, Math.round(m.x * width))),
    y: Math.min(height - 1, Math.max(0, Math.round(m.y * height))),
    w: Math.round(m.w * width), h: Math.round(m.h * height),
  }));
  return new Promise<Scene>((resolve, reject) => {
    const timer = setTimeout(() => done(undefined, "无法定位原作，请重试预览"), 4500);
    function done(scene?: Scene, error = "画面无法读取，请重试") {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      window.removeEventListener("message", receive);
      if (scene) resolve(scene);
      else reject(new Error(error));
    }
    function abort() { done(undefined, "已停止"); }
    function receive({ source, origin, data }: MessageEvent) {
      if (source !== frame.contentWindow || origin !== "null" || data?.token !== token || data.kind !== "studio:scene") return;
      if (data.limited) return done(undefined, "画面元素过多，请先缩小原稿范围");
      const { nodes, hit } = data;
      if (!Array.isArray(nodes) || !nodes.length || nodes.length > 500 || !nodes.every(isNode) ||
          !Array.isArray(hit) || hit.length !== points.length ||
          !hit.every(ids => Array.isArray(ids) && ids.length <= 8 && ids.every(Number.isSafeInteger))) return done();
      done({ nodes, viewport: [width, height], marks: points.map((point, i) => ({ ...point, hit: hit[i] })) });
    }
    signal.addEventListener("abort", abort);
    window.addEventListener("message", receive);
    frame.contentWindow?.postMessage({ kind: "studio:inspect", token, marks: points }, "*");
  });
}

export function boxesOf({ nodes, viewport: [w,h] }: Scene): Record<number, Mark> {
  const boxes: Record<number, Mark> = {};
  for (const [id,,,left,top,width,height] of nodes) {
    const x = Math.max(0, left) / w, y = Math.max(0, top) / h;
    const right = Math.min(1, (left + width) / w), bottom = Math.min(1, (top + height) / h);
    boxes[id] = { x: (x + right) / 2, y: (y + bottom) / 2, w: right - x, h: bottom - y };
  }
  return boxes;
}
