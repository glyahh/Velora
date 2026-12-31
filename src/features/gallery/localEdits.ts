import type { Edit } from "./nativeAgent";

function apply(source: string, edits: Edit[]) {
  const spans = edits.map(edit => ({ ...edit, start: source.indexOf(edit.old) }))
    .sort((a,b) => a.start - b.start);
  let cursor = 0, html = "";
  for (const { start, old, new: replacement } of spans) {
    if (!old || old === replacement || start < cursor || start !== source.lastIndexOf(old)) return;
    html += source.slice(cursor, start) + replacement;
    cursor = start + old.length;
  }
  return html + source.slice(cursor);
}

function isolatedPaint(source: string, html: string) {
  const mask = (text:string) => text.replace(/#[\da-f]{6}/gi, "#000000");
  if (mask(source) !== mask(html) || /\[\s*style\b/i.test(source)) return false;
  const controls = (text: string) => {
    const template = document.createElement("template");
    template.innerHTML = text;
    const paints: string[] = [];
    for (const el of template.content.querySelectorAll<HTMLElement>("button[style],input[style]")) {
      const style = el.getAttribute("style")!;
      el.setAttribute("style", style.replace(/(^|;)\s*((?:background-|border-)?color)\s*:\s*(#[\da-f]{6})(?=;|$)/gi,
        (_, prefix, property, value) => {
          paints.push(value);
          return prefix + property + ":#000000";
        }));
    }
    return { skeleton: template.innerHTML, paints };
  };
  const before = controls(source), after = controls(html);
  const differences = (a: string[], b: string[]) => a.filter((value,i) => value !== b[i]).length;
  const changed = differences(before.paints, after.paints);
  return before.skeleton === after.skeleton && changed > 0 &&
    changed === differences(source.match(/#[\da-f]{6}/gi) ?? [], html.match(/#[\da-f]{6}/gi) ?? []);
}

export function partialEdits(source: string, full: string, edits: Edit[]) {
  const choices: { label: string; html: string }[] = [];
  if (!edits?.length || edits.length > 64 || apply(source, edits) !== full) return choices;
  const groups = new Map<string, Edit[]>();
  for (const edit of edits) {
    const group = groups.get(edit.group) ?? [];
    group.push(edit);
    groups.set(edit.group, group);
  }
  if (groups.size < 2) return choices;
  for (const group of groups.values()) {
    const html = apply(source, group);
    if (html && html !== full && isolatedPaint(source, html)) {
      choices.push({ label: [...new Set(group.map(edit => edit.target))].join("、"), html });
    }
  }
  return choices;
}
