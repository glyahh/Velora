import { reportFailure, reportSuccess } from "@/components/studio/StudioNotice";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { StudioSelect } from "@/components/studio/StudioSelect";
import { Archive, CodeXml, FileUp, Folder, Link2, X } from "lucide-react";
import type { SaveItem } from "./catalog";
import { freshItem, importFiles, packHtml } from "./packages";

export function Sheet({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog className="library-sheet" ref={ref} onCancel={close} aria-label={title}>
      <header>
        <h2>{title}</h2>
        <button type="button" onClick={close} aria-label="关闭">
          <X size={17} />
        </button>
      </header>
      {children}
    </dialog>
  );
}

export function imageData(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("图片读取失败"));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
}

const categories = ["动效","组件","页面","设计系统","视觉特效"].map(value => ({ value, label:value }));

async function importImage(file: File) {
  if (file.size > 64 * 1024 * 1024) throw Error("请选择 64 MiB 以内的图片");
  const original = await imageData(file);
  const image = new Image();
  image.src = original;
  await image.decode();
  if (original.length <= 3 * 1024 * 1024 && (file.type === "image/gif" ||
    Math.max(image.naturalWidth,image.naturalHeight) <= 1400)) return { original, cover:original };
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight));
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("无法生成缩略图");
  ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const cover = canvas.toDataURL("image/webp",.87);
  if (!cover.startsWith("data:image/") || cover.length > 3 * 1024 * 1024) throw Error("无法压缩封面");
  return { original, cover };
}

const inputs = [
  { key: "link", label: "参考链接", Icon: Link2 },
  { key: "file", label: "文件", Icon: FileUp },
  { key: "folder", label: "文件夹", Icon: Folder },
  { key: "code", label: "代码", Icon: CodeXml },
] as const;

export function Collect({
  initialKind,
  save,
  close,
  added,
}: {
  initialKind?: string;
  save: SaveItem;
  close: () => void;
  added: (id: string) => void;
}) {
  const [mode, choose] = useState<(typeof inputs)[number]["key"]>("link");
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<Record<string,string>>({});
  const [duplicate, setDuplicate] = useState(false);
  const [isImage, setImage] = useState(false);
  const [kind, setKind] = useState(categories.find(c => c.value === initialKind)?.value ?? "组件");
  async function submit(form: HTMLFormElement) {
    if (busy) return;
    setBusy(true);
    try {
      const data = new FormData(form);
      const name = String(data.get("name") || "").trim();
      const content = String(data.get(mode) || "").trim();
      const files = data
        .getAll(mode)
        .filter((file): file is File => file instanceof File && file.size > 0);
      const first = files[0];
      const image = mode === "file" && first?.type.startsWith("image/");
      const link = mode === "link";
      const url = link ? URL.parse(content) : null;
      if (link && (!url || !/^https?:\/\//i.test(content) || !url.hostname)) {
        return reportFailure("请输入有效的链接", "请填写 http 或 https 链接");
      }
      if (mode === "code" && !content) return reportFailure("请输入代码");
      if ((mode === "file" || mode === "folder") && !first) {
        return reportFailure(mode === "file" ? "请选择文件" : "请选择文件夹");
      }
      const label =
        name ||
        (url
          ? url.hostname
          : first?.webkitRelativePath.split("/")[0] || first?.name || "新组件");
      const item = freshItem(label, link || image ? "外部资源库" : kind, url?.href ?? null);
      const picture = image ? await importImage(first) : null;
      if (picture) item.cover = picture.cover;
      const pack =
        link || image
          ? undefined
          : mode === "code"
            ? await packHtml(content)
            : await importFiles(files);
      await save(item, pack, false, {original:picture?.original, allowDuplicate:duplicate});
      added(item.id);
      reportSuccess("已保存到画廊");
    } catch (e) {
      if (e === "duplicate-asset") return setDuplicate(true);
      reportFailure("保存失败", e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet title="收集素材" close={close}>
      <form className="collect-form" noValidate onChange={() => setDuplicate(false)}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
        }}
      >
        <div className="library-tabs">
          {inputs.map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              title={label}
              aria-label={label}
              aria-pressed={mode === key}
              onClick={() => {
                setDuplicate(false);
                choose(key);
              }}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </div>
        <input hidden={mode !== "link"} name="link" aria-label="参考链接" placeholder="https://…" type="url" />
        <textarea hidden={mode !== "code"} name="code" aria-label="HTML 源码" rows={5} placeholder="HTML" />
        <input hidden={mode !== "file"} type="file" name="file" aria-label="收集文件" onChange={event => setImage(!!event.target.files?.[0]?.type.startsWith("image/"))}
          accept=".html,.htm,.zip,.png,.webp,.jpeg,.jpg,.gif" />
        <input hidden={mode !== "folder"} type="file" name="folder" aria-label="收集文件夹"
          multiple ref={node => { node?.setAttribute("webkitdirectory", ""); }} />
        <input name="name" maxLength={120} aria-label="名称" placeholder="名称（可选）"
          value={names[mode] ?? ""} onChange={event => setNames({...names, [mode]:event.target.value})}/>
        <div className="collect-actions">
          {mode !== "link" && !(mode === "file" && isImage) &&
          <StudioSelect value={kind} options={categories} ariaLabel="素材分类" onChange={setKind} />}
        <button className="studio-btn-primary" disabled={busy}>
          <Archive size={15} />
          {busy ? "正在保存…" : duplicate ? "已有相同素材，仍然保存" : mode === "link" ? "保存参考" : "保存到画廊"}
        </button>
        </div>
      </form>
    </Sheet>
  );
}
