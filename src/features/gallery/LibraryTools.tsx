import { reportFailure, reportSuccess } from "@/components/studio/StudioNotice";
import { useEffect, useRef, useState, type ReactNode } from "react";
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

const inputs = [
  { key: "link", label: "参考链接", Icon: Link2 },
  { key: "file", label: "文件", Icon: FileUp },
  { key: "folder", label: "文件夹", Icon: Folder },
  { key: "code", label: "代码", Icon: CodeXml },
] as const;

export function Collect({
  save,
  close,
  added,
}: {
  save: SaveItem;
  close: () => void;
  added: (id: string) => void;
}) {
  const [mode, choose] = useState<(typeof inputs)[number]["key"]>("link");
  const [busy, setBusy] = useState(false);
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
      const item = freshItem(label, link || image ? "外部资源库" : "组件", link ? content : null);
      if (image) item.cover = await imageData(first);
      const pack =
        link || image
          ? undefined
          : mode === "code"
            ? await packHtml(content)
            : await importFiles(files);
      await save(item, pack);
      added(item.id);
      reportSuccess("已保存到组件库");
    } catch (e) {
      reportFailure("保存失败", e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet title="收集素材" close={close}>
      <form className="collect-form" noValidate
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
        <input hidden={mode !== "file"} type="file" name="file" aria-label="收集文件"
          accept=".html,.htm,.zip,.png,.webp,.jpeg,.jpg,.gif" />
        <input hidden={mode !== "folder"} type="file" name="folder" aria-label="收集文件夹"
          multiple ref={node => { node?.setAttribute("webkitdirectory", ""); }} />
        <input name="name" maxLength={120} aria-label="名称" placeholder="名称（可选）" />
        <button className="studio-btn-primary" disabled={busy}>
          <Archive size={15} />
          {busy ? "正在保存…" : mode === "link" ? "保存参考" : "保存到组件库"}
        </button>
      </form>
    </Sheet>
  );
}
