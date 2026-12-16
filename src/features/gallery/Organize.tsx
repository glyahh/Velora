import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { Heart, RotateCcw, Star, Trash2 } from "lucide-react";
import { reportFailure, reportSuccess } from "@/components/studio/StudioNotice";
import { Sheet, imageData } from "./LibraryTools";
import type { CatalogItem } from "./catalog";
import "./organize.css";

const categories = ["动效", "组件", "页面", "设计系统", "视觉特效"];
const external = (item: CatalogItem) => item.kind === "外部资源库" || item.status === "仅参考";

function closeWhenIdle(busy: boolean, close: () => void) {
  return (event?: SyntheticEvent) => {
    if (busy) event?.preventDefault();
    else close();
  };
}

export function Organize({ items, save, close, remove }: {
  items: CatalogItem[];
  save: (item: CatalogItem) => Promise<void>;
  close: () => void;
  remove?: () => void;
}) {
  const [selection] = useState(() => items.map(item => item.id));
  const single = selection.length === 1;
  const [initial] = useState(items[0]);
  const [kind, setKind] = useState("");
  const [rating, setRating] = useState<number | null>(initial?.rating ?? null);
  const [tags, setTags] = useState(initial?.tags.join("，") ?? "");
  const [favorite, setFavorite] = useState<boolean>();
  const [failed, setFailed] = useState<string[]>();
  const [busy, setBusy] = useState(false);
  const candidates = failed ?? selection;
  const typedTags = [...new Set(tags.split(/[,，、\n]/).map(tag => tag.trim()).filter(Boolean))];
  const changedTags = single && tags !== initial.tags.join("，");
  const eligible = items.filter(item => !external(item)).length;

  function changes(item: CatalogItem) {
    const patch: Partial<CatalogItem> = {};
    if (!external(item) && kind && kind !== item.kind) patch.kind = kind;
    if (favorite !== undefined && favorite !== item.favorite) patch.favorite = favorite;
    if (single && rating !== initial.rating && rating !== item.rating) patch.rating = rating;
    if (changedTags && JSON.stringify(item.tags) !== JSON.stringify(typedTags)) patch.tags = typedTags;
    return patch;
  }

  async function apply() {
    if (busy) return;
    setBusy(true);
    const pending: string[] = [];
    const errors: string[] = [];
    const byId = new Map(items.map(item => [item.id, item]));
    for (const id of candidates) {
      const item = byId.get(id);
      try {
        if (!item || item.trashed) throw Error("素材已移除");
        const patch = changes(item);
        if (Object.keys(patch).length) await save({ ...item, ...patch });
      } catch (error) {
        pending.push(id);
        errors.push((item?.name ?? id) + " · " + String(error));
      }
    }
    setBusy(false);
    if (!pending.length) return close();
    setFailed(pending);
    reportFailure("保存失败", errors.join("\n"));
  }

  const canApply = failed || items.some(item => Object.keys(changes(item)).length);
  return <Sheet title={single ? "整理素材" : "整理 " + selection.length + " 项"} close={closeWhenIdle(busy, close)}>
    <form className="collect-form organize-form" onSubmit={event => { event.preventDefault(); void apply(); }}>
      <fieldset disabled={busy || !!failed}>
        {single ? <div className="organize-title">
          <strong data-studio-content="user">{initial.name}</strong>
          <button type="button" aria-label="收藏" aria-pressed={favorite ?? initial.favorite}
            onClick={() => setFavorite(favorite === undefined ? !initial.favorite : undefined)}>
            <Heart size={17} fill={(favorite ?? initial.favorite) ? "currentColor" : "none"}/>
          </button>
        </div> : <div className="library-tabs" role="group" aria-label="收藏">
          <button type="button" aria-pressed={favorite === undefined} onClick={() => setFavorite(undefined)}>保持原样</button>
          <button type="button" aria-pressed={favorite === true} onClick={() => setFavorite(true)}>
            <Heart size={14}/>收藏
          </button>
          <button type="button" aria-pressed={favorite === false} onClick={() => setFavorite(false)}>取消收藏</button>
        </div>}
        {eligible > 0 ? <label>
          {eligible === selection.length ? "分类" : "分类 · 仅限 " + eligible + " 项组件"}
          <select aria-label="分类" value={kind} onChange={event => setKind(event.target.value)}>
            <option value="">{single ? initial.kind + "（当前）" : "保持原样"}</option>
            {categories.filter(value => !single || value !== initial.kind).map(value =>
              <option key={value} value={value}>{value}</option>)}
          </select>
        </label> : <span>外部资源库</span>}
        {single && <>
          <div className="organize-rating" role="group" aria-label="评分">
            <span>评分</span>
            {[1, 2, 3, 4, 5].map(score => <button type="button" key={score} aria-label={score + " 星"}
              aria-pressed={score === rating} onClick={() => setRating(score)}>
              <Star size={18} fill={score <= (rating ?? 0) ? "currentColor" : "none"}/>
            </button>)}
            {rating !== null && <button type="button" onClick={() => setRating(null)}
              title="清除评分" aria-label="清除评分"><RotateCcw size={14}/></button>}
            {rating !== null && <output>{rating} / 5</output>}
          </div>
          <label>标签<input value={tags} placeholder="用逗号分隔" onChange={event => setTags(event.target.value)}/></label>
        </>}
      </fieldset>
      <div className="organize-actions">
        {remove && !failed && <button type="button" disabled={busy} onClick={remove}>
          <Trash2 size={15}/>移入废纸篓
        </button>}
        <button className="studio-btn-primary" disabled={busy || !canApply}>
          {busy ? "正在保存…" : failed ? "重试 " + failed.length + " 项" : "保存"}
        </button>
      </div>
    </form>
  </Sheet>;
}

const maxCover = 3 * 1024 * 1024;
const centered = { x: 50, y: 50, zoom: 1 };
const clamp = (value: number) => Math.min(100, Math.max(0, value));

export function CoverEditor({ file, save, close }: {
  file: File;
  save: (cover: string) => Promise<void>;
  close: () => void;
}) {
  const gif = file.type === "image/gif";
  const fits = 22 + Math.ceil(file.size / 3) * 4 < maxCover;
  const [animated, setAnimated] = useState(gif && fits);
  const [image, setImage] = useState<HTMLImageElement>();
  const [busy, setBusy] = useState(false);
  const [crop, setCrop] = useState(centered);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ left: number; top: number; x: number; y: number } | null>(null);
  useEffect(() => {
    const source = URL.createObjectURL(file);
    const picture = new Image();
    let alive = true;
    picture.src = source;
    void picture.decode().then(() => {
      if (alive) setImage(picture);
    }).catch(error => { if (alive) reportFailure("读取失败", error); });
    return () => { alive = false; URL.revokeObjectURL(source); };
  }, [file]);

  const width = image?.naturalWidth ?? 1;
  const height = image?.naturalHeight ?? 1;
  const scale = Math.max(1.86 / width, 1 / height) * crop.zoom;
  const extraX = Math.max(0, width * scale / 1.86 - 1);
  const extraY = Math.max(0, height * scale - 1);
  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !image || animated) return;
    const context = surface.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, surface.width, surface.height);
    const w = surface.width * (1 + extraX);
    const h = surface.height * (1 + extraY);
    context.drawImage(image, (surface.width - w) * crop.x / 100, (surface.height - h) * crop.y / 100, w, h);
  }, [image, crop, animated, extraX, extraY]);

  async function submit() {
    if (!image || busy) return;
    setBusy(true);
    try {
      let cover = animated ? await imageData(file) : canvas.current?.toDataURL("image/webp", .92);
      if (!animated && cover && cover.length >= maxCover)
        cover = canvas.current?.toDataURL("image/webp", .72);
      if (!cover?.startsWith("data:image/") || cover.length >= maxCover) throw Error("封面超过 3 MB");
      await save(cover);
      close();
      reportSuccess("已更新封面");
    } catch (error) { reportFailure("保存失败", error); }
    finally { setBusy(false); }
  }

  return <Sheet title="调整封面" close={closeWhenIdle(busy, close)}>
    <form className="collect-form cover-editor" onSubmit={event => { event.preventDefault(); void submit(); }}>
      {animated ? <img src={image?.src} alt="原动图预览"/> :
        <canvas aria-label="封面预览" ref={canvas} width={1488} height={800}
          onPointerDown={event => {
            if (busy || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { left: event.clientX, top: event.clientY, x: crop.x, y: crop.y };
          }}
          onPointerMove={event => {
            const start = drag.current;
            if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            const rect = event.currentTarget.getBoundingClientRect();
            setCrop({ ...crop,
              x: extraX ? clamp(start.x - (event.clientX - start.left) * 100 / (rect.width * extraX)) : crop.x,
              y: extraY ? clamp(start.y - (event.clientY - start.top) * 100 / (rect.height * extraY)) : crop.y,
            });
          }}
          onLostPointerCapture={() => { drag.current = null; }}/>}
      {gif && (fits ? <label className="check-label">
        <input type="checkbox" checked={animated} disabled={busy}
          onChange={event => setAnimated(event.target.checked)}/>保留原动图
      </label> : <span>原动图超过封面上限，将保存静态封面</span>)}
      {!animated && <fieldset disabled={!image || busy}>
        {([["zoom", "缩放"], ["x", "水平"], ["y", "垂直"]] as const).map(([key, label]) =>
          <label key={key}>{label}
            <input type="range" min={key === "zoom" ? 1 : 0} max={key === "zoom" ? 4 : 100}
              step={key === "zoom" ? .01 : 1} value={crop[key]}
              disabled={key === "x" && extraX < .001 || key === "y" && extraY < .001}
              onChange={event => setCrop({ ...crop, [key]: event.target.valueAsNumber })}/>
            <output>{Math.round(crop[key] * (key==="zoom"?100:1))}%</output>
          </label>)}
      </fieldset>}
      <div className="organize-actions">
        {!animated && <button type="button" disabled={busy} onClick={() => setCrop(centered)}>
          <RotateCcw size={15}/>重置
        </button>}
        <button className="studio-btn-primary" disabled={busy || !image}>{busy ? "正在保存…" : "保存封面"}</button>
      </div>
    </form>
  </Sheet>;
}
