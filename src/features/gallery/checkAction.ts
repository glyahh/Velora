// Serialized into the disposable preview. Keep this self-contained and never run
// model code in the host. Only probe the declared primary action, never arbitrary links.
export async function checkAction(waitForControl = false) {
  const visible = (el: Element | null): el is Element => {
    if (!el?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
  const controls = () => Array.from(document.querySelectorAll<HTMLElement>("[data-v-check]"))
    .filter(el => visible(el) && !el.closest(':disabled,[aria-disabled="true"],[inert]'));
  const findControl = () => {
    const candidates = controls();
    const first = candidates[0];
    const declaration = first?.dataset.vCheck?.trim();
    if (!declaration || !/^click\s+\S+\s+change$/.test(declaration)) return first;
    // Selecting an already active option can legitimately leave the result unchanged.
    for (const state of ["aria-pressed", "aria-selected", "aria-checked"]) {
      if (first.getAttribute(state) !== "true") continue;
      return candidates.find(el => el.getAttribute(state) === "false" &&
        el.dataset.vCheck?.trim() === declaration) ?? first;
    }
    return first;
  };
  let control = findControl();
  if (!control && waitForControl) {
    await delay(240);
    control = findControl();
  }
  if (!control) return "unverified";
  if (control.hasAttribute("data-v-manual") || control.closest("a,area,input[type=submit],input[type=image],input[type=reset]") ||
      (control instanceof HTMLButtonElement && control.form && control.type !== "button")) return "unverified";
  const declaration = control.dataset.vCheck!.trim();
  const [declaredAction, id, declaredEffect, extra] = declaration.split(/\s+/);
  // Clicking a single select opens its picker. The observable action is choosing an option.
  const action = declaredAction === "click" && control instanceof HTMLSelectElement ? "input" : declaredAction;
  if (extra || !id || !["show", "hide", "change", "move"].includes(declaredEffect)) return "unverified";
  const target = () => document.getElementById(id.replace(/^#/, ""));

  // A choice can drive both a drawing and a separate measurement. Neither a
  // changing legend nor the order of hidden SVG layers proves the drawing changed.
  const controlled = control.getAttribute("aria-controls")?.trim().split(/\s+/) ?? [];
  const primary = target();
  const readouts = controlled.filter(key => key !== primary?.id && document.getElementById(key) instanceof HTMLOutputElement);
  const drawing = action === "click" && declaredEffect === "change" && primary && controlled.includes(primary.id) &&
    readouts.length && (primary instanceof SVGSVGElement || primary.querySelector("svg"));
  function geometry(root: Element) {
    const shapes: string[] = [];
    const nodes = root.querySelectorAll("path,polygon,polyline,rect,circle,ellipse,line");
    if (nodes.length > 4096) return;
    for (const node of nodes) {
      if (!(node instanceof SVGGeometryElement) || node.closest("defs,clipPath,mask,pattern,symbol,marker") ||
          !node.checkVisibility({ opacityProperty:true, visibilityProperty:true })) continue;
      const m = node.getCTM();
      if (!m) continue;
      const box = node.getBBox();
      if (!box.width && !box.height) continue;
      shapes.push(JSON.stringify([node.localName, box.x, box.y, box.width, box.height,
        m.a, m.b, m.c, m.d, m.e, m.f, node.getAttribute("d"), node.getAttribute("points")]));
    }
    return shapes.length ? JSON.stringify(shapes.sort()) : undefined;
  }
  function measure() {
    const root = target();
    if (!visible(root)) return;
    const values = readouts.map(key => {
      const el = document.getElementById(key);
      return el instanceof HTMLOutputElement && visible(el) ? el.innerText.trim() : "";
    });
    const shape = geometry(root);
    if (shape && values.every(Boolean)) return { shape, values };
  }

  // Compare rendered properties, not classes, data attributes or the test marker.
  const sample = document.createElement("canvas");
  sample.width = sample.height = 96;
  const ctx = sample.getContext("2d", { willReadFrequently: true });
  let ignorePixels = false;
  function snapshot() {
    const root = target();
    if (!visible(root)) return "";
    const parts = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let item: Node | null = root;
    for (let i = 0; i < 100 && item; i++, item = walker.nextNode()) {
      const el = item as HTMLElement;
      if (!visible(el)) continue;
      const style = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      parts.push(r.x, r.y, r.width, r.height, style.transform, style.opacity, style.background,
        style.color, style.fill, style.stroke, style.clipPath, style.filter, el.getAttribute("d"),
        el.getAttribute("points"), el.getAttribute("src"), el !== control && el instanceof HTMLInputElement ? el.value : "");
      if (!ignorePixels && el instanceof HTMLCanvasElement && ctx && el.width && el.height) {
        ctx.clearRect(0, 0, 96, 96);
        ctx.drawImage(el, 0, 0, 96, 96);
        const pixels = ctx.getImageData(0, 0, 96, 96).data;
        let hash = 0;
        for (const byte of pixels) hash = (Math.imul(31, hash) + byte) | 0;
        parts.push(hash);
      }
    }
    return JSON.stringify([root.innerText ?? root.textContent, ...parts]);
  }

  const waitFor = async (matches: (value: string) => boolean) => {
    for (const ms of [45, 90, 170, 300, 470, 750]) {
      await delay(ms);
      if (matches(snapshot())) return true;
    }
    return false;
  };

  async function perform(el: HTMLElement, short = false) {
    if (action === "click") {
      if (el instanceof SVGElement || el instanceof HTMLCanvasElement) {
        const r = el.getBoundingClientRect();
        const clientX = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2;
        const clientY = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2;
        const hit = document.elementFromPoint(clientX, clientY);
        if (hit === el && el instanceof SVGSVGElement && !el.childElementCount) return false;
        if (!hit || !el.contains(hit) || hit.closest("a,area,button,input,select,textarea,[data-v-manual]")) return false;
        for (const type of ["pointerdown", "pointerup", "click"]) {
          hit.dispatchEvent(new PointerEvent(type, {
            clientX, clientY, bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true,
            button: 0, buttons: type === "pointerdown" ? 1 : 0, detail: type === "click" ? 1 : 0,
          }));
        }
      } else if (el instanceof HTMLElement) el.click();
      else return false;
      return true;
    }
    if (action === "input") {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement)) return false;
      const before = el.value;
      if (el instanceof HTMLSelectElement) {
        if (el.multiple) return false;
        const option = Array.from(el.options).find(item =>
          item.value !== before && !item.hidden && !item.matches(":disabled") &&
          !item.closest("optgroup[hidden]"));
        if (!option) return false;
        el.selectedIndex = option.index;
      } else if (el.readOnly) return false;
      else if (el instanceof HTMLInputElement && el.type === "range") {
        const lo = Number(el.min || 0), hi = Number(el.max || 100);
        el.valueAsNumber = el.valueAsNumber > (lo + hi) / 2 ? lo : hi;
      } else if (el instanceof HTMLInputElement && el.type === "number") {
        if (el.step === "any") return false;
        el.stepUp();
        if (el.value === before) el.stepDown();
      } else if (el instanceof HTMLTextAreaElement || ["text", "search"].includes(el.type)) {
        el.value = el.value === "Aa" ? "Bb" : "Aa";
      } else return false;
      if (el.value === before) return false;
      el.dispatchEvent(new InputEvent("input", { bubbles: true }));
      if (el.isConnected) el.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    if (action !== "drag") return false;
    const direction = el.dataset.vDrag || "right";
    if (!["right", "left", "down", "up"].includes(direction)) return false;
    const vertical = direction === "down" || direction === "up";
    el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const r = el.getBoundingClientRect();
    const track = el.dataset.vTrack ? document.getElementById(el.dataset.vTrack) : el;
    if (!visible(track)) return false;
    const bounds = track.getBoundingClientRect();
    const low = Math.max(1, vertical ? bounds.top : bounds.left);
    const high = Math.min((vertical ? innerHeight : innerWidth) - 1, vertical ? bounds.bottom : bounds.right);
    const adjusted = high - low;
    if (adjusted < 30) return false;
    const cross = vertical ? r.left + r.width / 2 : r.top + r.height / 2;
    const sign = direction === "left" || direction === "up" ? -1 : 1;
    const start = track === el ? (sign > 0 ? low + adjusted * .15 : high - adjusted * .15)
      : vertical ? r.top + r.height / 2 : r.left + r.width / 2;
    const end = sign > 0 ? high - adjusted * .15 : low + adjusted * .15;
    if (sign * (end - start) < 15) return false;
    const distance = (end - start) * (short ? .05 : 1);
    function point(fraction: number) {
      const position = start + distance * fraction;
      return { clientX: vertical ? cross : position, clientY: vertical ? position : cross };
    }
    const origin = point(0);
    const hit = document.elementFromPoint(origin.clientX, origin.clientY);
    const nested = hit?.closest("a,area,button,input,textarea,select");
    if (!hit || !el.contains(hit) || nested && nested !== el) return false;
    const pointer = (type: string, fraction: number) => {
      hit.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerType: "mouse", pointerId: 1, isPrimary: true,
        button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1,
        ...point(fraction),
      }));
    };
    pointer("pointerdown", 0);
    for (const progress of [.15, .4, .7, 1]) {
      await delay(20);
      pointer("pointermove", progress);
    }
    pointer("pointerup", 1);
    return true;
  }

  const initialTarget = target();
  if ((!initialTarget && declaredEffect !== "show") ||
      (initialTarget === control && !(control instanceof HTMLCanvasElement) && declaredEffect === "change")) return "unverified";
  // An explicitly hidden result revealed by a click or selection must pass the show probe.
  const reveal = declaredEffect === "change" && (action === "click" || action === "input") &&
    initialTarget instanceof HTMLElement && initialTarget.hidden === true && !visible(initialTarget);
  const effect = reveal ? "show" : declaredEffect;
  if (effect === "move" && matchMedia("(prefers-reduced-motion: reduce)").matches) return "unverified";
  if (action === "input" && effect === "change") {
    // Complete declared prerequisites. Fields with separate empty results can
    // also depend on each other when they belong to the same visible input group.
    const groupSelector = "form,fieldset,section,[role=group]";
    const group = target()?.getAttribute("data-empty") === "true" ? control.closest(groupSelector) : null;
    function sharesEmptyGroup(el: HTMLElement) {
      if (!group || el.closest(groupSelector) !== group) return false;
      const related = /^input\s+#?(\S+)\s+change$/.exec(el.dataset.vCheck?.trim() ?? "");
      return related && document.getElementById(related[1])?.getAttribute("data-empty") === "true";
    }
    const companions = controls().filter(el => el !== control &&
      (el.dataset.vCheck?.trim() === declaration || sharesEmptyGroup(el)) &&
      !el.hasAttribute("data-v-manual") && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
      !el.readOnly && !el.value);
    if (companions.length > 6) return "unverified";
    for (const field of companions) {
      if (!field.isConnected || !await perform(field)) return "unverified";
    }
  }
  // Only a required field or an explicit validation error justifies entering test text.
  // This runs in the disposable copy. A live character counter is not a successful click.
  const scopeSelector = "form,fieldset,section,[role=group]";
  const scope = action === "click" ? control.closest(scopeSelector) ?? control.parentElement : null;
  const textFields = Array.from(scope?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
    'textarea,input:not([type]),input[type=text]',
  ) ?? []).filter(el => visible(el) && !el.value && !el.readOnly && !el.matches(":disabled") &&
    !el.closest('[inert],[aria-disabled="true"]') && (el.closest(scopeSelector) ?? scope) === scope);
  const invalidText = (el: HTMLElement) => el.getAttribute("aria-invalid") === "true";
  const prepare = async (fields: typeof textFields) => {
    const field = fields[0];
    if (fields.length !== 1 || !visible(field) || field.value || field.readOnly || field.matches(":disabled") ||
        field.closest('[data-v-manual],[inert],[aria-disabled="true"]') || field.hasAttribute("data-v-check") ||
        (field.autocomplete && field.autocomplete !== "off") || field.minLength > 100) return false;
    const length = Math.min(Math.max(2, field.minLength), field.maxLength < 0 ? 100 : field.maxLength);
    field.value = "A".repeat(length);
    if (!field.value || !field.validity.valid || field.value.length < field.minLength) return false;
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    if (field.isConnected) field.dispatchEvent(new Event("change", { bubbles: true }));
    await delay(55);
    return field.isConnected && !!field.value && control.isConnected && !control.matches(":disabled");
  };
  const required = textFields.filter(el => el.required || el.getAttribute("aria-required") === "true" || invalidText(el));
  if (required.length && !await prepare(required)) return "unverified";
  if (action === "drag" || (action === "click" && (control instanceof SVGElement || control instanceof HTMLCanvasElement))) {
    control.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  }
  if (drawing && !reveal) {
    if (control.dataset.vUndo || control.getAttribute("aria-pressed") === "true" ||
        control.getAttribute("aria-selected") === "true" || control.getAttribute("aria-checked") === "true")
      return "unverified";
    const start = measure();
    if (!start) return "unverified";
    await delay(90);
    if (JSON.stringify(start) !== JSON.stringify(measure()) || !await perform(control)) return "unverified";
    let partial = false;
    let last = "";
    for (const ms of [90, 170, 300, 470, 750]) {
      await delay(ms);
      const current = measure();
      if (!current) return "unverified";
      const changed = current.shape !== start.shape;
      const updates = current.values.map((value, i) => value !== start.values[i]);
      partial ||= changed || updates.some(Boolean);
      const settled = changed && updates.every(Boolean) ? JSON.stringify(current) : "";
      if (settled && settled === last) return "ok";
      last = settled;
    }
    return partial ? "unverified" : "change";
  }
  let before = snapshot();
  const placeholder = effect === "show" && !!before && initialTarget !== control &&
    initialTarget?.getAttribute("data-empty") === "true";
  const renderedText = (el: Element | null) => el instanceof HTMLElement ? el.innerText.replace(/\s+/g, " ").trim() : "";
  const placeholderText = placeholder ? renderedText(initialTarget) : "";
  // An input may name the final result in its probe but control an intermediate
  // output. A visible update there is evidence of activity, not proof of completion.
  const linkedId = control.dataset.vResult?.trim().replace(/^#/, "");
  const feedback = action === "input" && effect === "change" && linkedId &&
    control.getAttribute("aria-controls")?.split(/\s+/).includes(linkedId)
    ? document.getElementById(linkedId) : null;
  const feedbackText = () => feedback !== initialTarget && feedback !== control && visible(feedback)
    ? renderedText(feedback) : "";
  const initialFeedback = feedbackText();
  if (effect === "show" ? !!before && !placeholder : !before) return "initial";
  if (effect === "change" || effect === "move" || placeholder || reveal) {
    const canvas = initialTarget?.matches("canvas") || initialTarget?.querySelector("canvas");
    await delay(canvas ? 110 : 55);
    if (feedbackText() !== initialFeedback) return "unverified";
    if (snapshot() !== before) {
      if (!canvas) return "unverified";
      ignorePixels = true;
      before = snapshot();
      await delay(55);
      if (!before || snapshot() !== before) return "unverified";
    }
  }
  const undoId = control.dataset.vUndo;
  if (action === "drag" && control.hasAttribute("data-v-threshold")) {
    if (!await perform(control, true)) return "unverified";
    if (!await waitFor(value => value === before)) return "undo";
  }
  async function attempt(el: HTMLElement) {
    if (!await perform(el)) return "unverified";
    if (textFields.length && el === control && !required.length) {
      // A newly opened editor belongs to the next step, never fill or click it here.
      const invalid = textFields.filter(invalidText);
      if (invalid.length) {
        if (!await prepare(invalid) || !visible(el)) return "unverified";
        before = snapshot();
        if (effect === "show" ? !!before !== placeholder : !before) return "unverified";
        await delay(55);
        if (snapshot() !== before || !await perform(el)) return "unverified";
      }
    }
    if (effect === "move") {
      const released = snapshot();
      return released && await waitFor(value => !!value && value !== released) ? "ok" : ignorePixels ? "unverified" : "motion";
    }
    if (placeholder) {
      // A permanent result region can reveal content without becoming visible.
      return await waitFor(value => {
        const result = target();
        const text = renderedText(result);
        return Boolean(value && result?.getAttribute("data-empty") !== "true" && text && text !== placeholderText);
      }) ? "ok" : "show";
    }
    if (await waitFor(value => effect === "hide" ? !value : !!value && value !== before)) return "ok";
    if (ignorePixels || (effect === "change" && (target()?.getElementsByTagName("*").length ?? 0) >= 100))
      return "unverified";
    const updated = feedbackText();
    if (updated && updated !== initialFeedback) return "unverified";
    if (effect === "show" && !target()) return "unverified";
    return effect === "show" ? "show" : effect === "hide" ? "hide" : "change";
  }
  const result = await attempt(control);
  if (result !== "ok" || !undoId) return result;
  const undo = document.getElementById(undoId);
  if (!(undo instanceof HTMLElement) || !visible(undo) || undo.matches(':disabled,[aria-disabled="true"],a,area') || undo.closest("[inert]") ||
      (undo instanceof HTMLButtonElement && undo.form && undo.type !== "button")) return "undo";
  undo.click();
  if (!await waitFor(value => value === before)) return "undo";
  const repeated = findControl();
  if (!repeated || repeated.dataset.vCheck !== control.dataset.vCheck) return "undo";
  return attempt(repeated);
}
