import { Check, CircleAlert, Copy, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

type FailureSummary =
  | "请先采用当前稿或返回原稿" | "请等待原稿加载完成" | "请选择具体模型"
  | "启动失败" | "欢迎页动效不可用"
  | "原密钥清理失败"
  | "识别失败" | "拆分失败" | "文件夹读取失败" | "附件读取失败" | "本机试听素材不可用"
  | "X 媒体未读取，尚未发送" | "链接未读取，尚未发送" | "模型请求失败" | "模型授权失败" | "生成超时" | "连接失败" | "同步未完成" | "等待联网" | "读取失败" | "保存失败"
  | "预览失败" | "复制失败" | "操作失败" | "请输入制作要求" | "素材已更新"
  | "偏好保存失败" | "请输入有效的链接" | "请输入代码" | "请选择文件" | "请选择文件夹";

type SuccessSummary =
  | "已保存到画廊" | "已复制" | "已导出到下载目录" | "已更新封面"
  | "已移到废纸篓" | "已从本机移除" | "已恢复素材" | "已删除草稿"
  | "参考已读取" | "已保存当前帧" | "已保存制作偏好" | "已保存审美偏好" | "本轮未更新偏好" | "已停止";

type Message =
  | { kind: "error"; summary: FailureSummary; detail: string; signal?: AbortSignal; persistent?: boolean }
  | { kind: "success"; summary: SuccessSummary; path?: string };

const notifications = new EventTarget();

function notify(detail: Message) {
  notifications.dispatchEvent(new CustomEvent("notice", { detail }));
}

export function reportFailure(
  summary: FailureSummary,
  reason?: unknown,
  signal?: AbortSignal,
  { persistent }: { persistent?: boolean } = {},
) {
  const detail = reason instanceof Error ? reason.message : String(reason ?? "");
  if (detail !== "已取消" && !signal?.aborted) notify({ kind: "error", summary, detail, signal, persistent });
}

export function reportSuccess(summary: SuccessSummary, path?: string) {
  notify({ kind: "success", summary, path });
}

function safeDetail(text: string) {
  return text
    .replace(/\b(?:Bearer\s+|gh[pousr]_|github_pat_|ntn_|secret_|sk-)[\w.~-]+/gi, "[已隐藏]")
    .replace(/([?&](?:token|access_token|code|sig|key)=)[^&#\s]+/gi, "$1[已隐藏]");
}

function enter(node: HTMLElement) {
  // Keep the top edge anchored. The same surface stretches, opens and settles.
  node.animate([
    { transform: "translateY(-46px) scale(.13,.68)", easing: "cubic-bezier(.24,0,.5,1)" },
    { transform: "translateY(0) scale(.19,1.14)", offset: .42, easing: "cubic-bezier(.25,.65,.24,1)" },
    { transform: "translateY(0) scale(1.045,.96)", offset: .81, easing: "ease-out" },
    { transform: "none" },
  ], { duration: 560 });
  node.querySelectorAll(".notice-icon, .notice-text, button").forEach((child, i) => {
    child.animate([
      { opacity: 0, transform: "translateY(-3px)" },
      { opacity: 1, transform: "none" },
    ], { duration: 185, delay: 290 + 18 * i, easing: "ease-out", fill: "backwards" });
  });
}

type NoticeProps = { message: Message; dismiss: () => void; retry?: () => void };

function Banner({ message, dismiss, retry }: NoticeProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState(false);
  const [feedback, setFeedback] = useState("");
  const error = message.kind === "error";
  const signal = error ? message.signal : undefined;
  const persistent = error && message.persistent;
  const copyValue = error ? safeDetail(message.detail) : message.path;
  const copyLabel = error ? "复制错误详情" : "复制文件路径";

  const close = useCallback(() => {
    const node = ref.current;
    if (!node || matchMedia("(prefers-reduced-motion: reduce)").matches) return dismiss();
    if (node.dataset.closing) return;
    node.dataset.closing = "true";
    node.animate([
      { transform: "none" },
      { transform: "scale(.96,1.07)", offset: .25 },
      { transform: "translateY(-108%) scale(.4,.86)" },
    ], { duration: 270, easing: "ease-in", fill: "forwards" }).onfinish = dismiss;
  }, [dismiss]);

  useLayoutEffect(() => {
    const node = ref.current!;
    if (!node.isConnected) return;
    if (signal?.aborted) return dismiss();
    if (!node.matches(":popover-open")) node.showPopover();
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    if (!motion.matches) enter(node.querySelector<HTMLElement>(".notice-surface")!);
    const finish = () => node.getAnimations({ subtree: true }).forEach(animation => animation.finish());
    const dialog = node.closest("dialog");
    motion.addEventListener("change", finish);
    signal?.addEventListener("abort", dismiss);
    dialog?.addEventListener("close", dismiss);
    return () => {
      motion.removeEventListener("change", finish);
      signal?.removeEventListener("abort", dismiss);
      dialog?.removeEventListener("close", dismiss);
    };
  }, [dismiss, signal]);

  useEffect(() => {
    const timer = hovered || persistent ? undefined : window.setTimeout(close, error ? 5500 : 3000);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (!ref.current?.contains(event.target as Node) && document.querySelector("dialog[open], [role=menu], .engine-board, .agent-history, .card-rename-row")) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener("keydown", escape, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("keydown", escape, true);
    };
  }, [close, error, feedback, hovered, persistent]);

  async function copy() {
    if (!copyValue) return;
    try {
      await navigator.clipboard.writeText(copyValue);
      setFeedback("已复制");
    } catch {
      setFeedback("复制失败");
    }
  }

  return (
    <div className="studio-notice" ref={ref} popover="manual" onPointerEnter={() => setHovered(true)} onPointerLeave={() => setHovered(false)}>
      <div className="notice-surface">
        <span className="notice-icon" aria-hidden="true">{error ? <CircleAlert size={18}/> : <Check size={18}/>}</span>
        <span className="notice-text" role={error ? "alert" : "status"} title={error ? undefined : message.path}>
          {feedback || message.summary}
        </span>
        {retry && (
          <button type="button" className="notice-retry" aria-label="重试读取" title="重试读取" onClick={retry}>
            <RotateCcw size={16}/>
          </button>
        )}
        {copyValue && (
          <button type="button" aria-label={copyLabel} title={copyLabel} onClick={copy}>
            {feedback === "已复制" ? <Check size={16}/> : <Copy size={16}/>}
          </button>
        )}
        <button type="button" aria-label="关闭提示" onClick={close}><X size={16}/></button>
      </div>
    </div>
  );
}

export function StudioNotice({ retryRead }: { retryRead?: { signal: AbortSignal; run: () => void } }) {
  const [notice, setNotice] = useState<{ message: Message; id: number }>();
  useLayoutEffect(() => {
    let id = 0;
    const receive = (event: Event) => {
      const message = (event as CustomEvent<Message>).detail;
      const next = { message, id: ++id };
      setNotice(current => {
        if (current?.message.kind === "error" && !current.message.signal?.aborted) {
          if (message.kind === "success" || (message.summary === current.message.summary &&
            message.detail === current.message.detail && message.signal === current.message.signal)) return current;
        }
        return next;
      });
    };
    notifications.addEventListener("notice", receive);
    return () => notifications.removeEventListener("notice", receive);
  }, []);

  const dismiss = useCallback(() => {
    setNotice(current => current === notice ? undefined : current);
  }, [notice]);

  const retry = retryRead && notice?.message.kind === "error" && notice.message.signal === retryRead.signal
    ? retryRead.run : undefined;
  return notice && <NoticePortal key={notice.id} message={notice.message} dismiss={dismiss} retry={retry} />;
}

function NoticePortal(props: NoticeProps) {
  // Saving can close a modal in the same React commit. Resolve its owner after
  // that commit and only then mount the popover, exactly once.
  const [owner, setOwner] = useState<Element | null>(null);
  useLayoutEffect(() => {
    setOwner(document.querySelector("dialog:modal") ?? document.body);
  }, []);
  return owner && createPortal(<Banner {...props} />, owner);
}
