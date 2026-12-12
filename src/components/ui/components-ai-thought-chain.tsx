import { Check, ChevronDown, Circle, CircleAlert, Loader2, Minus } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

type StepStatus = "done" | "active" | "pending" | "stopped" | "failed";

const statusLabels: Record<StepStatus, string> = {
  done: "已完成",
  active: "进行中",
  pending: "等待中",
  stopped: "未完成",
  failed: "生成失败",
};

function StatusIcon({ status }: { status: StepStatus }) {
  if (status === "done") return <Check size={12} strokeWidth={3} />;
  if (status === "active") return <Loader2 size={20} />;
  if (status === "failed") return <CircleAlert size={20} />;
  if (status === "stopped") return <Minus size={14} />;
  return <Circle size={20} />;
}

export function ThoughtChain({ children }: { children: ReactNode }) {
  return <div className="thought-chain" role="group" aria-label="处理记录">{children}</div>;
}

export function ThoughtChainStep({
  title,
  status,
  statusLabel,
  expanded = status === "active",
  action,
  children,
}: {
  title: string;
  status: StepStatus;
  statusLabel?: string;
  expanded?: boolean;
  action?: ReactNode;
  children?: ReactNode;
}) {
  const id = useId();
  const [choice, setChoice] = useState<boolean>();
  const open = choice ?? expanded;
  const label = <span className="thought-label">{title}</span>;
  return (
    <div className="thought-step" data-status={status}>
      <span className="thought-icon" role="img" aria-label={statusLabel ?? statusLabels[status]}>
        <StatusIcon status={status} />
      </span>
      <div className="thought-body">
        <div className="thought-heading">
          {children ? (
            <button
              type="button"
              className="thought-trigger"
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setChoice(!open)}
            >
              {label}
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          ) : label}
          {action}
        </div>
        {children && (
          <div className="thought-content" id={id} inert={!open} aria-hidden={!open}>
            <div className="thought-clip">{children}</div>
          </div>
        )}
      </div>
    </div>
  );
}

export function ThoughtChainItem({ children }: { children: ReactNode }) {
  return <div className="thought-item">{children}</div>;
}
