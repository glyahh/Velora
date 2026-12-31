import artTools from "./artTools.js?raw";

import { invoke } from "@tauri-apps/api/core";
const plates = new Map(["passage-1","silk-1","ice-1"].map(id =>
  [id,async()=>({default:await invoke<string>("local_art",{name:id+".jpg"})})] as const));

// Runs inside the exported document. A player can switch one img between several covers.
function bindPlates(entries: [string, string][]) {
  const sources = new Map(entries);
  const current = new WeakMap<HTMLImageElement, string>();
  function apply(img: HTMLImageElement) {
    const id = img.dataset.velora;
    if (!id || current.get(img) === id) return;
    const src = sources.get(id);
    if (!src) return;
    current.set(img, id);
    img.src = src;
  }
  document.querySelectorAll<HTMLImageElement>("img[data-velora]").forEach(img => {
    apply(img);
    new MutationObserver(() => apply(img)).observe(img, { attributeFilter: ["data-velora"] });
  });
}

export async function artworkHtml(html: string, mode: "embed" | "edit") {
  if (!/data-velora\s*=|\bVArt\b|data-v-art/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  let changed = false;
  const tools = doc.querySelector("script[data-v-art]");
  if (mode === "edit" && tools) {
    tools.remove();
    changed = true;
  } else if (mode === "embed" && !tools &&
      Array.from(doc.scripts).some(s => /\bVArt\b/.test(s.textContent ?? ""))) {
    const script = doc.createElement("script");
    script.dataset.vArt = "1";
    script.textContent = artTools;
    doc.head.prepend(script);
    changed = true;
  }
  const binding = doc.querySelector("script[data-velora-plates]");
  if (binding && mode === "edit") {
    binding.remove();
    changed = true;
  }
  const images = binding && mode === "embed" ? [] : Array.from(doc.querySelectorAll<HTMLImageElement>("img[data-velora]"));
  if (mode === "embed" && images.some(img => !img.getAttribute("src")) &&
      /dataset\.velora|setAttribute\(\s*["']data-velora/.test(html)) {
    const entries: [string, string][] = [];
    for (const [id, load] of plates) {
      if (html.includes(id)) entries.push([id, (await load()).default]);
    }
    const script = doc.createElement("script");
    script.setAttribute("data-velora-plates", "1");
    script.textContent = "(" + bindPlates.toString() + ")(" + JSON.stringify(entries) + ")";
    doc.body.append(script);
    changed = true;
  } else {
    for (const img of images) {
      const load = plates.get(img.dataset.velora!);
      const src = img.getAttribute("src");
      if (mode === "edit") {
        if (load && src?.startsWith("data:") && src === (await load()).default) {
          img.removeAttribute("src");
          changed = true;
        }
      } else if (!src) {
        if (!load) throw new Error("缺少本地画面资源");
        img.src = (await load()).default;
        changed = true;
      }
    }
  }
  return changed ? "<!doctype html>" + doc.documentElement.outerHTML : html;
}
