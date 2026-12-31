import { limit } from "./archive";
import { separateLinks } from "./resourceLinks";
import { reportFailure, reportSuccess } from "@/components/studio/StudioNotice";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Layers, Type, WandSparkles } from "lucide-react";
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
  useLayoutEffect(() => {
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

async function droppedFolder(root: FileSystemEntry) {
  const files: File[] = [];
  let size = 0;
  async function walk(entry: FileSystemEntry) {
    if (entry.isDirectory) {
      const reader=(entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch=await new Promise<FileSystemEntry[]>((ok,fail)=>reader.readEntries(ok,fail));
        if (!batch.length) return;
        for (const child of batch) await walk(child);
      }
    }
    const file=await new Promise<File>((ok,fail)=>(entry as FileSystemFileEntry).file(ok,fail));
    size+=file.size;
    if (size>limit || files.length>=1024) throw Error("请将素材整理到 128 MiB 和 1024 个文件以内");
    Object.defineProperty(file,"webkitRelativePath",{value:entry.fullPath.slice(1)});
    files.push(file);
  }
  await walk(root);
  if (!files.length) throw Error("文件夹为空");
  return files;
}

const inputs = [
  { key: "link", label: "参考链接", Icon: Link2 },
  { key: "file", label: "文件", Icon: FileUp },
  { key: "folder", label: "文件夹", Icon: Folder },
  { key: "code", label: "代码", Icon: CodeXml },
] as const;

export function Collect({
  create,
  initialKind,
  save,
  close,
  showSaved,
}: {
  create: (task: {url:string; more?:string[]; name:string; brief:string; kind:string}) => void;
  initialKind?: string;
  save: SaveItem;
  close: () => void;
  showSaved: (id: string) => void;
}) {
  const [mode, choose] = useState<(typeof inputs)[number]["key"]>("link");
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<Record<string,string>>({});
  const [duplicate, setDuplicate] = useState(false);
  const [isImage, setImage] = useState(false);
  const [kind, setKind] = useState(categories.find(c => c.value === initialKind)?.value ?? "组件");
  const [brief,setBrief] = useState("");
  const [linkText,setLinkText] = useState("");
  const [selection,setSelection] = useState<Record<string,string>>({});
  const [folder,setFolder]=useState<File[]>();
  const [dragging,setDragging]=useState(false);
  async function dropFolder(event:React.DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    const items=event.dataTransfer.items;
    const root=items.length===1 && items[0].webkitGetAsEntry?.();
    if (!root || !root.isDirectory) return reportFailure("请选择文件夹","一次只能拖入一个文件夹");
    setBusy(true);
    try {
      const files=await droppedFolder(root);
      setFolder(files);
      setSelection(prev=>({...prev,folder:root.name}));
      setDuplicate(false);
    } catch (error) {reportFailure("文件夹读取失败",error)}
    finally {setBusy(false)}
  }
  function pasteLink(event: React.ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData.getData("text/plain").trim().match(/^(https?:\/\/\S+)\s+([\s\S]+)$/i);
    if (!pasted || brief.trim()) return;
    event.preventDefault();
    setLinkText(pasted[1]);
    setBrief(pasted[2].trim());
    setDuplicate(false);
  }
  async function submit(form: HTMLFormElement, make: boolean) {
    if (busy) return;
    const dialog = form.closest("dialog");
    try {
      const data = new FormData(form);
      setBusy(true);
      const name = String(data.get("name") || "").trim();
      const content = String(data.get(mode) || "").trim();
      const files = mode==="folder" && folder ? folder : data
        .getAll(mode)
        .filter((file): file is File => file instanceof File && file.name !== "");
      const first = files[0];
      const image = mode === "file" && first?.type.startsWith("image/");
      const link = mode === "link";
      const url = link ? URL.parse(content) : null;
      if (link && (!url || url.password || url.username || /\s/.test(content) || !/^https?:\/\//i.test(content) || !url.hostname)) {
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
      if (link && make && url) {
        if (!brief.trim()) return reportFailure("请输入制作要求");
        const parsed = separateLinks(brief,[url.href]);
        if (!parsed.brief.trim()) return reportFailure("请输入制作要求");
        create({name, url:parsed.urls[0], more:parsed.urls.slice(1), brief, kind});
        return;
      }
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
      if (dialog?.isConnected && dialog.open) showSaved(item.id);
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
      <form className="collect-form create-asset" aria-busy={busy} noValidate onChange={() => setDuplicate(false)}
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "create");
        }}
      >
        <fieldset disabled={busy} className="contents">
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
          {mode === "link" && <label className="collect-field"><Link2/>
            <input type="url" name="link" aria-label="参考链接" placeholder="粘贴参考链接" value={linkText}
              onPaste={pasteLink} onChange={e=>setLinkText(e.target.value)}/>
          </label>}
          <textarea hidden={mode !== "code"} name="code" aria-label="HTML 源码" rows={5} placeholder="HTML" />
          {(["file","folder"] as const).map(key => <label key={key} hidden={mode!==key} className="local-picker"
            data-folder={key==="folder" || undefined}
            data-dragging={key==="folder" && dragging || undefined}
            onDragOver={key==="folder"?e=>{e.preventDefault();if (!busy) setDragging(true)}:undefined}
            onDragLeave={()=>setDragging(false)}
            onDrop={key==="folder"?dropFolder:undefined}>
            {key==="file"?<FileUp/>:<Folder/>}
            <span>{selection[key] || (key==="file"?"选择文件":"选择文件夹或拖到这里")}</span>
            <input type="file" name={key} aria-label={key==="file"?"收集文件":"收集文件夹"}
              multiple={key==="folder"} accept={key==="file"?".html,.htm,.zip,.png,.webp,.jpeg,.jpg,.gif":undefined}
              ref={node=>{if(key==="folder") node?.setAttribute("webkitdirectory","")}}
              onChange={e=>{
                const files=e.target.files;
                if(key==="folder")setFolder(undefined);
                const first=files?.[0];
                if(key==="file") setImage(!!first?.type.startsWith("image/"));
                setSelection({...selection,[key]:first?.webkitRelativePath.split("/")[0] || first?.name || ""});
              }}/>
          </label>)}
          <label className="collect-field"><Type/>
            <input name="name" maxLength={120} aria-label="名称" placeholder="名称（可选）"
              value={names[mode] ?? ""} onChange={event => setNames({...names, [mode]:event.target.value})}/>
          </label>
          {mode==="link" && <label className="collect-field description"><WandSparkles/>
            <textarea aria-label="创作描述" rows={3} placeholder="想参考哪一部分？希望做成什么样？"
              maxLength={3000} value={brief} onChange={e=>setBrief(e.target.value)}/>
          </label>}
          <div className="collect-actions" data-link={mode==="link" || undefined}>
            {!(mode === "file" && isImage) && <label className="collect-kind">{mode==="link" && <span>素材分类</span>}
              <Layers/>{kind}<ChevronDown/>
              <select aria-label="素材分类" value={kind} onChange={e=>setKind(e.target.value)}>
                {categories.map(o=><option key={o.value}>{o.label}</option>)}
              </select>
            </label>}
            {mode==="link" ? <>
              <button className="collect-link" type="submit" value="save" aria-label="保存参考">
                {busy?"正在保存…":duplicate?"仍然保存":"仅保存链接"}
              </button>
              <button className="studio-btn-primary" type="submit" value="create">
                <WandSparkles size={16}/>交给 Agent 制作
              </button>
            </> : <button className="studio-btn-primary">
              <Archive size={15} />{busy ? "正在保存…" : duplicate ? "已有相同素材，仍然保存" : "保存到画廊"}
            </button>}
          </div>
        </fieldset>
      </form>
    </Sheet>
  );
}
