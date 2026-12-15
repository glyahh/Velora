import { Copy, Pencil, Play, Square } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef } from "react";

export interface ContextMenuState {
  x: number;
  y: number;
  itemId: string;
  canPreview: boolean;
  isPreviewing: boolean;
}

interface StudioContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
  children?: React.ReactNode;
  onPreview: () => void;
  onStopPreview: () => void;
  onRename: () => void;
  onCopy: () => void;
}

export function StudioContextMenu({
  menu,
  children,
  onClose,
  onPreview,
  onStopPreview,
  onRename,
  onCopy,
}: StudioContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const handlePointer = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("pointerdown", handlePointer);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", handlePointer);
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("blur", onClose);
    };
  }, [menu, onClose]);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!menu || !node) return;
    const place = () => {
      node.style.left = Math.max(6, Math.min(menu.x, innerWidth - node.offsetWidth - 6)) + "px";
      node.style.top = Math.max(6, Math.min(menu.y, innerHeight - node.offsetHeight - 6)) + "px";
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(node);
    window.addEventListener("resize", place);
    node.querySelector<HTMLElement>('[role="menuitem"]')?.focus({preventScroll:true});
    return () => {
      window.removeEventListener("resize", place);
      resize.disconnect();
    };
  }, [menu]);

  return (
    <AnimatePresence>
      {menu && (
        <motion.div
          ref={ref}
          role="menu"
          className="studio-context-menu"
          onKeyDown={event => {
            if (!["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
            const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')];
            const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
            event.preventDefault();
            buttons[event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
              (i + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length]?.focus();
          }}
          initial={{ opacity: 0, scale: 0.94, y: -4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.94, y: -4 }}
          transition={{ type: "spring", stiffness: 560, damping: 30 }}
        >
          {children}
          {menu.canPreview && (
            <button
              type="button"
              role="menuitem"
              className="studio-context-item"
              onClick={() => {
                if (menu.isPreviewing) onStopPreview();
                else onPreview();
                onClose();
              }}
            >
              {menu.isPreviewing ? (
                <>
                  <Square size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>停止预览</span>
                </>
              ) : (
                <>
                  <Play size={13} strokeWidth={1.8} aria-hidden="true" />
                  <span>实时预览</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="studio-context-item"
            onClick={() => {
              onRename();
              onClose();
            }}
          >
            <Pencil size={13} strokeWidth={1.7} aria-hidden="true" />
            <span>重命名</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="studio-context-item"
            onClick={() => {
              onCopy();
              onClose();
            }}
          >
            <Copy size={13} strokeWidth={1.7} aria-hidden="true" />
            <span>复制指令</span>
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
