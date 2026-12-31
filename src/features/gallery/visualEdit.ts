const marker = "data-studio-edit-text";

function textParents(doc: Document) {
  return [doc.body, ...doc.body.querySelectorAll("*")].filter(el =>
    !el.closest("script,style,template,noscript,textarea,select,canvas,[contenteditable]") &&
    Array.from(el.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()));
}

export function markEditableText(doc: Document) {
  textParents(doc).forEach((el, index) => el.setAttribute(marker, String(index)));
}

export type TextTarget = { parent: number; index: number; original: string };
export type EditBox = { x: number; y: number; w: number; h: number };
export type VisualTarget = { box: EditBox; x: number; y: number; description: string; text?: TextTarget };

export function changeSelectedText(html: string, target: TextTarget, value: string) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const el = textParents(doc)[target.parent];
  const node = el && Array.from(el.childNodes).filter(node => node.nodeType === Node.TEXT_NODE)[target.index];
  if (!node || node.textContent !== target.original) return undefined;
  node.textContent = value;
  const leading = html.match(/^\s*(?:<!--[\s\S]*?-->\s*)+/)?.[0] ?? "";
  return leading + "<!doctype html>" + doc.documentElement.outerHTML;
}

// Runs inside the sandboxed artwork frame. The host never receives executable markup.
export function installVisualEdit() {
  let token: string | undefined;
  let selected: { node: Text; original: string } | undefined;
  let target: { element: Element; node?: Text } | undefined;
  const attribute = "data-studio-edit-text";
  const post = (kind: string, data = {}) => {
    if (token) parent.postMessage({ kind, token, ...data }, "*");
  };
  function box(rect: DOMRect) {
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    return { x: left / innerWidth, y: top / innerHeight,
      w: Math.max(0, Math.min(innerWidth, rect.right) - left) / innerWidth,
      h: Math.max(0, Math.min(innerHeight, rect.bottom) - top) / innerHeight };
  }
  function range(node: Text) {
    const result = document.createRange();
    result.selectNodeContents(node);
    return result;
  }
  function describe(element: Element) {
    const parts = [];
    for (let el: Element | null = element; el && el !== document.body; el = el.parentElement) {
      const index = Array.from(el.parentElement?.children ?? []).indexOf(el) + 1;
      parts.unshift(el.localName + (el.id ? "#" + el.id : "") + `:nth-child(${index})`);
    }
    const label = element.getAttribute("aria-label") ?? element.getAttribute("alt") ?? element.getAttribute("class") ?? "";
    return ("body" + (parts.length ? " > " + parts.join(" > ") : "") + (label ? " · " + label : "")).slice(-500);
  }
  function hit(event: PointerEvent | MouseEvent) {
    const element = document.elementFromPoint(event.clientX, event.clientY);
    if (!element) return;
    const sourceId = element.getAttribute(attribute);
    let node: Text | undefined;
    let text: { parent: number; index: number; original: string } | undefined;
    if (sourceId !== null && /^\d+$/.test(sourceId) &&
        document.querySelectorAll(`[${attribute}="${sourceId}"]`).length === 1) {
      const nodes = Array.from(element.childNodes).filter((n): n is Text => n.nodeType === Node.TEXT_NODE);
      const index = nodes.findIndex(n => n.data.trim() && Array.from(range(n).getClientRects()).some(r =>
        event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom));
      if (index >= 0) {
        node = nodes[index];
        text = { parent: Number(sourceId), index, original: node.data };
      }
    }
    target = { element, node };
    return { box: box(node ? range(node).getBoundingClientRect() : element.getBoundingClientRect()),
      x: event.clientX / innerWidth, y: event.clientY / innerHeight, description: describe(element), text };
  }
  function reset() {
    if (selected) selected.node.data = selected.original;
    selected = undefined;
    target = undefined;
    token = undefined;
  }
  addEventListener("message", event => {
    if (event.source !== parent || typeof event.data?.token !== "string") return;
    const data = event.data;
    if (data.kind === "studio:edit-start") {
      reset();
      token = data.token;
      return;
    }
    if (token !== data.token) return;
    if (data.kind === "studio:edit-stop") reset();
    if (data.kind === "studio:edit-value" && selected && typeof data.value === "string") {
      selected.node.data = data.value;
      refresh();
    }
  });
  function refresh() {
    if (selected && selected.node.isConnected) post("studio:edit-box", { box: box(range(selected.node).getBoundingClientRect()) });
    else post("studio:edit-hover", { box: null });
  }
  addEventListener("scroll", refresh, true);
  addEventListener("resize", refresh);
  addEventListener("pointermove", event => {
    if (!token || selected || !event.isTrusted) return;
    post("studio:edit-hover", { box: hit(event)?.box ?? null });
  }, true);
  addEventListener("pointerout", event => {
    if (!selected && !event.relatedTarget) post("studio:edit-hover", { box: null });
  }, true);
  for (const name of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "contextmenu"]) {
    addEventListener(name, event => {
      if (!token || !event.isTrusted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (name !== "click" || selected || !(event instanceof MouseEvent)) return;
      const result = hit(event);
      if (!result) return;
      if (result.text && target?.node) selected = { node: target.node, original: target.node.data };
      post("studio:edit-select", { target: result });
    }, true);
  }
  addEventListener("keydown", event => {
    if (token && event.isTrusted && event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      event.stopImmediatePropagation();
      post("studio:edit-escape");
    }
  }, true);
}
