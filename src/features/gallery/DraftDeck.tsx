import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Ellipsis, FileCode2, FileText, FolderOpen, Pencil, RefreshCw, Trash2, X } from "lucide-react";
import { Sheet } from "./LibraryTools";
import type { DraftSlot } from "./catalog";
import { selectedVersion, type Draft } from "./drafts";
import { previewReferences } from "./reference";
import "./draft-deck.css";

export type Card = { key: DraftSlot; draft: Draft };
export const cardName = (d: Draft) => d.name.trim() || d.reference?.label || d.linkReferences[0]?.reference.label || d.turns[0]?.brief.slice(0, 30) || "未命名草稿";

export function canReference({ draft }: Card) {
  const reference = previewReferences(draft.reference, draft.linkReferences);
  return !!(draft.versions.length || reference?.source || reference?.frames.length);
}

export function collectReferences(cards: Card[], selections?: Draft["frameSelections"]) {
  const images: string[] = [];
  const sources: string[] = [];
  const labels = cards.map(({ draft, key }, index) => {
    const label = `附件 ${index + 1} · ${cardName(draft)}`;
    const reference = previewReferences(draft.reference, draft.linkReferences);
    const code = selectedVersion(draft)?.html || reference?.source;
    if (code) sources.push(label + "\n" + code);
    const frames = draft.versions.length ? [] : reference?.frames.filter((_, i) =>
      !selections?.[key] || selections[key].includes(i)) ?? [];
    const first = images.length + 1;
    images.push(...frames);
    if (!code && !frames.length) throw Error("此草稿暂无可引用的内容");
    return label + (code ? "（源码）" : "") + (frames.length ? `（图 ${first}${frames.length > 1 ? " 至 " + images.length : ""}）` : "");
  });
  return {
    images,
    source: sources.join("\n\n"),
    brief: labels.length ? "\n以下附件按选择顺序排列，仅作参考。本轮要求和当前稿优先。\n" + labels.join("\n") : "",
  };
}

function Icon({ draft }: { draft: Draft }) {
  const image = !draft.versions.length && (draft.gallery?.cover || draft.reference?.frames[0]);
  if (image) return <img alt="" src={image} />;
  return draft.versions.length || draft.reference?.source ? <FileCode2 size={20} /> : <FileText size={20} />;
}

type Selection = { chosen: Card[]; toggle: (key: DraftSlot) => void; disabled: boolean };
export function Attachments({ chosen, missing, toggle, disabled, preview, sample }: Selection & {missing: DraftSlot[]; preview:()=>void; sample?:{ image?: string; remove:()=>void }}) {
  return <div className="draft-chips" role="group" aria-label="已引用">
    {missing.map((key,i) => <div className="ref-chip" key={key}>
      <button type="button" disabled={disabled} aria-label={"移除失效引用 "+(i+1)} onClick={()=>toggle(key)}>引用失效<X size={14}/></button>
    </div>)}
    {chosen.map(({key,draft},i)=><div className="ref-chip" key={key} title={cardName(draft)}>
      <button type="button" disabled={disabled} onClick={preview} aria-label={"查看 "+cardName(draft)}>
        <Icon draft={draft}/><i>{i+1}</i><span data-studio-content="user">{cardName(draft).replace(/\.[a-z0-9]{1,10}$/i,"")}</span>{cardName(draft).match(/\.[a-z0-9]{1,10}$/i)?.[0]}
      </button>
      <button type="button" disabled={disabled} aria-label={"取消引用 "+cardName(draft)} onClick={()=>toggle(key)}><X size={14}/></button>
    </div>)}
    {sample && <div className="ref-chip">
      <button type="button" disabled={disabled} onClick={preview} aria-label="查看审美参考">
        {sample.image && <img alt="" src={sample.image}/>}<span>审美参考</span>
      </button>
      <button type="button" disabled={disabled} aria-label="取消引用审美参考" onClick={sample.remove}><X size={14}/></button>
    </div>}
  </div>;
}

export function DraftDeck({ cards, chosen, toggle, disabled, preview, resume, rename, remove, replace, resumeOnClick, page, pages, setPage }: Selection & {
  page: number; pages: number; setPage: (page: number) => void;
  resumeOnClick: boolean;
  cards: Card[];
  preview: (draft: Draft) => ReactNode;
  resume: (card: Card) => void;
  rename: (card: Card, name: string) => void;
  remove: (card: Card) => void;
  replace: (card: Card) => void;
}) {
  const [menu, setMenu] = useState<DraftSlot>();
  const [dialog, setDialog] = useState<"rename" | "remove">();
  const root = useRef<HTMLElement>(null);
  const visible = cards.slice().reverse();
  const current = cards.find(c => c.key === menu);
  function close() { setMenu(undefined); setDialog(undefined); }
  return <>
    <section ref={root} className="draft-deck" aria-label="草稿" data-open={!!menu || chosen.length > 0}
      onBlur={e => { if (!dialog && !e.currentTarget.contains(e.relatedTarget)) setMenu(undefined); }}
      onKeyDown={e => { if (e.key === "Escape") close(); }}>
      {visible.map((card, i) => {
        const { key, draft } = card;
        const name = cardName(draft);
        const n = visible.length === 3 ? [-1,1,0][i] : i-(visible.length-1)/2;
        const selected = chosen.findIndex(c => c.key === key);
        const usable = (!resumeOnClick || draft.upload) && canReference(card);
        return <div className="draft-piece" key={key} data-menu={menu === key}
          style={{ "--side": n, "--distance": Math.abs(n) } as CSSProperties}>
          <button className="draft-tile" type="button" disabled={disabled}
            aria-label={(usable ? "引用 " : "继续编辑 ") + name} title={name}
            aria-pressed={selected >= 0} onClick={() => { close(); if (usable) toggle(key); else resume(card); }}>
            <span className="draft-cover" data-studio-content="artwork">
              {preview(draft) ?? <Icon draft={draft}/>}
            </span>
            <small>{draft.versions.length ? "草稿 · v" + selectedVersion(draft)!.number : draft.gallery ? "画廊" : draft.upload ? "文件" : "草稿"}</small>
            <b data-studio-content="user">{name}</b>
            {selected >= 0 && <i>{selected+1}</i>}
          </button>
          <button type="button" className="draft-edit" aria-label={"管理 " + name} disabled={disabled}
            aria-expanded={menu === key} onClick={() => setMenu(menu === key ? undefined : key)}><Ellipsis size={16}/></button>
          {menu === key && !dialog && <div className="draft-actions">
            {!draft.upload && <button onClick={() => { close(); resume(card); }}><FolderOpen/>继续编辑</button>}
            <button onClick={() => setDialog("rename")}><Pencil/>重命名</button>
            {draft.upload && <button onClick={() => { close(); replace(card); }}><RefreshCw/>替换文件</button>}
            <button onClick={() => setDialog("remove")}><Trash2/>删除草稿</button>
          </div>}
        </div>;
      })}
      {pages > 1 && <div className="draft-pages">
        <button aria-label="上一组草稿" disabled={disabled || !page} onClick={() => { close(); setPage(page-1); }}><ChevronLeft/></button>
        <button aria-label="下一组草稿" disabled={disabled || page+1>=pages} onClick={() => { close(); setPage(page+1); }}><ChevronRight/></button>
      </div>}
    </section>
    {current && dialog && <Sheet title={dialog === "rename" ? "重命名" : "删除草稿"} close={close}>
      {dialog === "rename" ? <form onSubmit={event => {
        event.preventDefault();
        const name = String(new FormData(event.currentTarget).get("name")).trim();
        if (name) { rename(current, name); close(); }
      }}>
        <input name="name" aria-label="草稿名称" maxLength={120} required defaultValue={cardName(current.draft)} autoFocus/>
        <button className="studio-btn-primary">保存</button>
      </form> : <div className="settings-body">
        <strong data-studio-content="user">{cardName(current.draft)}</strong>
        <button className="studio-btn-primary" onClick={() => { remove(current); close(); }}>确认删除</button>
      </div>}
    </Sheet>}
  </>;
}
