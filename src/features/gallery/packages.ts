import { artworkHtml } from "./artwork";
import { invoke } from "@tauri-apps/api/core";
import { checkName, limit, type Unpacked } from "./archive";
import type { CatalogItem } from "./catalog";
import { readVariantSnippet } from "./preview";

export type Files = Record<string, string>;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function encode(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 32768)
    text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
}
export function decode(encoded: string) {
  return Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
}
export const textFile = (files: Files, name: string) => decoder.decode(decode(files[name]));
async function descriptor(path: string, bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return {
    path,
    bytes: bytes.length,
    sha256: Array.from(new Uint8Array(digest), (x) => x.toString(16).padStart(2, "0")).join(""),
  };
}
function normalizeHtml(html: string, path: string, files: Map<string, Uint8Array>) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!html.trim() || !doc.body) throw new Error("请提供可运行的 HTML");
  if (
    doc.querySelector(
      "iframe,object,embed,base,meta[http-equiv],script[src^='http'],link[href^='http']",
    )
  )
    throw new Error("请将依赖打包到本地，再导入离线 HTML");
  for (const node of doc.querySelectorAll("*")) {
    if (node.getAttributeNames().some((name) => name.toLowerCase().startsWith("on")))
      throw new Error("请将内联事件移到 script 中");
  }
  const prefix = path.slice(0, path.lastIndexOf("/") + 1);
  let i = 0;
  for (const node of doc.querySelectorAll("style,script:not([src])")) {
    const script = node.tagName === "SCRIPT";
    const content = node.textContent ?? "";
    if (!content.trim()) {
      node.remove();
      continue;
    }
    if (script && node.getAttribute("type") === "application/json") continue;
    let name: string;
    do {
      name = "studio-" + ++i + (script ? ".js" : ".css");
    } while (files.has(prefix + name));
    files.set(prefix + name, encoder.encode(content));
    if (script) {
      node.textContent = "";
      node.setAttribute("src", name);
    } else {
      const link = doc.createElement("link");
      link.rel = "stylesheet";
      link.href = name;
      const media = node.getAttribute("media");
      if (media) link.media = media;
      node.replaceWith(link);
    }
  }
  return "<!doctype html>" + doc.documentElement.outerHTML;
}
function rewriteCss(css: string, origin: string, resolve: (path: string) => string) {
  if (/@import\s/i.test(css)) throw new Error("请把 @import 样式合并到本地 CSS");
  return css.replace(
    /url\(\s*(["']?)([^"')]+)\1\s*\)/gi,
    (match: string, _quote: string, url: string) => {
      if (/^(data:|#)/i.test(url)) return match;
      return 'url("' + resolve(pathAt(origin, url.trim())) + '")';
    },
  );
}
function rewriteSrcset(value: string, origin: string, resolve: (path: string) => string) {
  // A URL may contain commas (notably data:). Only trailing commas or commas
  // after a width/density descriptor separate candidates.
  const candidates: string[] = [];
  const urls = /[^,\t\n\f\r ][^\t\n\f\r ]*/g;
  for (let match; (match = urls.exec(value)); ) {
    let length = match[0].length;
    while (match[0][length - 1] === ",") length--;
    const url = match[0].slice(0, length);
    let descriptor = "";
    if (url === match[0]) {
      const comma = value.indexOf(",", urls.lastIndex);
      const end = comma < 0 ? value.length : comma;
      descriptor = value.slice(urls.lastIndex, end);
      urls.lastIndex = end;
    }
    const target = /^(data:|#)/i.test(url) ? url : resolve(pathAt(origin, url));
    candidates.push(target + descriptor);
  }
  return candidates.join(", ");
}
function requireContent(path: string, bytes: Uint8Array) {
  if (!bytes.length && !/\.(?:css|js|mjs)$/.test(path)) throw Error("素材文件为空 " + path);
}

function checkDependencies(files: Map<string, Uint8Array>, missing = "素材缺少 ") {
  function check(path: string) {
    if (!files.has(path.slice("preview/".length))) throw new Error(missing + path);
    return path;
  }
  for (const [name, bytes] of files) {
    const origin = "preview/" + name;
    if (name.endsWith(".css")) rewriteCss(decoder.decode(bytes), origin, check);
    if (!name.endsWith(".html")) continue;
    const doc = new DOMParser().parseFromString(decoder.decode(bytes), "text/html");
    for (const el of doc.querySelectorAll("img[srcset],source[srcset]"))
      rewriteSrcset(el.getAttribute("srcset") || "", origin, check);
    for (const el of doc.querySelectorAll("[src],link[href],video[poster],image[href],[style]")) {
      for (const attr of ["src", "href", "poster"]) {
        const value = el.getAttribute(attr);
        if (value && !/^(data:|#)/i.test(value)) check(pathAt(origin, value));
      }
      rewriteCss(el.getAttribute("style") || "", origin, check);
    }
  }
}
async function build(files: Map<string, Uint8Array>, original?: string): Promise<Files> {
  if (!files.has("index.html")) throw new Error("素材目录里需要 index.html 或 manifest.json");
  for (const [path, bytes] of files) {
    checkName(path);
    requireContent("preview/" + path, bytes);
    if (path.endsWith(".html"))
      files.set(path, encoder.encode(normalizeHtml(decoder.decode(bytes), path, files)));
  }
  checkDependencies(files);
  const pack: Files = {};
  const list = [];
  for (const [path, bytes] of files) {
    const target = "preview/" + path;
    pack[target] = encode(bytes);
    list.push(await descriptor(target, bytes));
  }
  if (original) pack["src/entry.html"] = encode(encoder.encode(original));
  pack["manifest.json"] = encode(
    encoder.encode(JSON.stringify({ version: 1, entry: "preview/index.html", files: list })),
  );
  return pack;
}
export async function packHtml(source: string) {
  // Only the fixed offline envelope may be unpacked for a native preview.
  const marker = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; base-uri \'none\'; form-action \'none\'; object-src \'none\'; frame-src \'none\'; worker-src \'none\'; connect-src \'none\'; img-src data: blob:; font-src data: blob:; media-src data: blob:; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'"><meta http-equiv="x-dns-prefetch-control" content="off">';
  const at = source.indexOf(marker);
  const preview = at>=0 && source.slice(0,at).trimEnd().endsWith('<meta charset="utf-8">') &&
    source.slice(at+marker.length).startsWith('<script data-v-offline>') ? source.replace(marker,"") : source;
  const html = await artworkHtml(preview, "embed");
  return build(new Map([["index.html", encoder.encode(html)]]), html);
}
export async function importFiles(input: File[]): Promise<Files> {
  if (!input.length) throw new Error("请选择文件");
  const files = new Map<string, Uint8Array>();
  let size = 0;
  const names = new Set<string>();
  const admit = (path: string, bytes: number) => {
    checkName(path);
    size += bytes;
    if (size > limit || names.size >= 1024)
      throw new Error("请将素材整理到 128 MiB 和 1024 个文件以内");
    if (names.has(path)) throw new Error("存在重名文件");
    names.add(path);
  };
  const first = input[0];
  if (input.length === 1 && first.name.toLowerCase().endsWith(".zip")) {
    if (first.size > limit) throw new Error("压缩包过大");
    const worker = new Worker(new URL("./unpack.worker.ts", import.meta.url), { type:"module" });
    try {
      const result = await new Promise<Unpacked>((resolve,reject) => {
        worker.onmessage = event => resolve(event.data);
        worker.onerror = () => reject(new Error("解压失败"));
        worker.postMessage(first);
      });
      if ("error" in result) throw Error(result.error);
      for (const [name,bytes] of Object.entries(result.files)) files.set(name,bytes);
    } finally { worker.terminate(); }
  } else if (input.length === 1 && !first.webkitRelativePath && /\.html?$/i.test(first.name)) {
    if (first.size > limit) throw new Error("HTML 文件过大");
    return packHtml(await first.text());
  } else {
    for (const file of input) {
      const name = file.webkitRelativePath || file.name;
      admit(name, file.size);
      files.set(name, new Uint8Array(await file.arrayBuffer()));
    }
  }
  const roots = new Set([...files.keys()].map((p) => p.split("/")[0]));
  const root = roots.size === 1 && !files.has([...roots][0]) ? [...roots][0] + "/" : "";
  const normalized = new Map([...files].map(([k, v]) => [k.slice(root.length), v]));
  const manifestFile = normalized.get("manifest.json");
  if (manifestFile) {
    const manifest: unknown = JSON.parse(decoder.decode(manifestFile));
    if (!manifest || typeof manifest !== "object" || !("files" in manifest) || !Array.isArray(manifest.files))
      throw Error("无效的素材清单");
    const preview = new Map<string, Uint8Array>();
    for (const file of manifest.files) {
      const path: unknown = file?.path;
      if (typeof path !== "string" || !path.startsWith("preview/")) throw Error("无效的预览资源路径");
      const content = normalized.get(path);
      if (!content) throw Error("素材清单中的文件缺失 " + path);
      requireContent(path, content);
      preview.set(path.slice("preview/".length), content);
    }
    checkDependencies(preview, "素材清单未声明 ");
    return Object.fromEntries([...normalized].map(([k, v]) => [k, encode(v)]));
  }
  return build(normalized);
}
export function readFiles(item: CatalogItem) {
  return invoke<Files>("read_package", { id: item.id, versionKey: item.versionKey });
}
function pathAt(entry: string, path: string) {
  const url = new URL(path, "https://studio.invalid/" + entry);
  if (url.origin !== "https://studio.invalid" || !url.pathname.startsWith("/preview/"))
    throw new Error("素材依赖外部文件");
  return decodeURI(url.pathname.slice(1));
}
export function standalone(files: Files) {
  if (files["src/entry.html"]) return textFile(files, "src/entry.html");
  const manifest: unknown = JSON.parse(textFile(files, "manifest.json"));
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !("entry" in manifest) ||
    typeof manifest.entry !== "string"
  )
    throw new Error("无效的素材清单");
  const entry = manifest.entry;
  const doc = new DOMParser().parseFromString(textFile(files, entry), "text/html");
  const dataUrl = (path: string) => {
    if (!Object.hasOwn(files, path)) throw new Error("资源缺失，请导出整包");
    const ext = path.split(".").pop();
    const types: Record<string, string> = {
      png: "image/png",
      svg: "image/svg+xml",
      jpeg: "image/jpeg",
      jpg: "image/jpeg",
      avif: "image/avif",
      webp: "image/webp",
      woff2: "font/woff2",
      woff: "font/woff",
      mp4: "video/mp4",
      webm: "video/webm",
    };
    if (!ext || !types[ext]) throw new Error("请导出完整素材包");
    return "data:" + types[ext] + ";base64," + files[path];
  };
  for (const el of doc.querySelectorAll("script[src],link[rel=stylesheet]")) {
    const script = el.tagName === "SCRIPT";
    const path = pathAt(entry, el.getAttribute(script ? "src" : "href") || "");
    if (!Object.hasOwn(files, path)) throw new Error("缺少依赖，请导出完整素材包");
    const block = doc.createElement(script ? "script" : "style");
    if (el.getAttribute("type") === "module") block.setAttribute("type", "module");
    const media = el.getAttribute("media");
    if (!script && media) block.setAttribute("media", media);
    const content = textFile(files, path);
    if (script && /\bimport\s*(?:\(|\{|["'*]|\w)/.test(content))
      throw new Error("模块源码需要导出完整素材包");
    block.textContent = script
      ? content.replace(/<\/script/gi, "<\\/script")
      : rewriteCss(content, path, dataUrl);
    el.replaceWith(block);
  }
  for (const node of doc.querySelectorAll("img[srcset],source[srcset]"))
    node.setAttribute("srcset", rewriteSrcset(node.getAttribute("srcset") || "", entry, dataUrl));
  for (const node of doc.querySelectorAll("[src],[poster],[style],image[href]")) {
    for (const attr of ["src", "poster", "href"]) {
      const path = node.getAttribute(attr);
      if (path && !/^(data:|#)/i.test(path)) node.setAttribute(attr, dataUrl(pathAt(entry, path)));
    }
    const style = node.getAttribute("style");
    if (style) node.setAttribute("style", rewriteCss(style, entry, dataUrl));
  }
  return "<!doctype html>" + doc.documentElement.outerHTML;
}
export async function componentCode(item: CatalogItem, variant?: string) {
  if (!item.versionKey) throw new Error("请先收录可运行文件");
  if (variant) return readVariantSnippet({ id: item.id, versionKey: item.versionKey }, variant);
  return standalone(await readFiles(item));
}
export function freshItem(name: string, kind: string, url: string | null = null): CatalogItem {
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    kind,
    status: kind === "外部资源库" ? "仅参考" : "待核验",
    tags: [],
    technology: kind === "外部资源库" ? [] : ["HTML", "CSS", "JS"],
    rating: null,
    favorite: false,
    notionUrl: "",
    originalUrl: url,
    license: "",
    lastEdited: new Date().toISOString(),
    version: null,
    versionKey: null,
  };
}
