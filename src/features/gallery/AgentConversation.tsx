import { ArrowUpRight } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { ThoughtChain, ThoughtChainItem, ThoughtChainStep } from "@/components/ui/components-ai-thought-chain";

const activityNames = {
  reply: "生成回复",
  command: "运行命令",
  files: "修改文件",
  search: "搜索",
  mcp: "MCP 调用",
};

type ProgressPhase = "read" | "work" | "pack";

export type Activity = { id: string; kind: keyof typeof activityNames; state: "started" | "completed" | "failed" };
export type GenerationEvent = {
  id: string;
  stage: "read.started" | "work.started" | "turn.started" | "item.started" | "item.completed" | "turn.completed" | "output.started" | "answer.preview";
  answer?: string;
  item?: { id: string; kind: Activity["kind"]; failed?: boolean } | null;
};
export type TurnResult =
  | { state: "answered"; answer: string }
  | { state: "running" | "stopped" | "interrupted" | "failed" }
  | { state: "ready"; versionId: string; number: number; summary: string };
export type AgentTurn = {
  id: string;
  brief: string;
  input?: {
    version?: number;
    frames: number;
    annotated: boolean;
    annotations?: { x: number; y: number; text: string }[];
    provider: string;
    nativeScope?: string;
  };
  activity: Activity[];
  phase?: ProgressPhase;
  result: TurnResult;
};
export type LiveTurn = {
  id: string;
  activity: Activity[];
  packing: boolean;
  phase?: ProgressPhase;
  receiving?: boolean;
  answer?: string;
  stopping?: boolean;
  nativePhase?: "checking" | "repairing";
};

export function receiveProgress(run: LiveTurn, event: GenerationEvent): LiveTurn {
  if (event.id !== run.id || run.packing || run.stopping || run.nativePhase === "checking") return run;
  switch (event.stage) {
    case "output.started":
      return run.receiving ? run : { ...run, phase: "work", receiving: true };
    case "answer.preview":
      if (!event.answer || event.answer === run.answer) return run;
      return { ...run, phase: "work", receiving: true, answer: event.answer };
    case "read.started":
      return run.phase || run.activity.length ? run : { ...run, phase: "read" };
    case "work.started":
    case "turn.started":
      return run.phase === "work" ? run : { ...run, phase: "work" };
    case "turn.completed":
      return { ...run, phase: "pack", packing: true };
    case "item.started":
    case "item.completed": {
      const item = event.item;
      if (!item) return run;
      const previous = run.activity.find((step) => step.id === item.id);
      const state = item.failed ? "failed" : event.stage === "item.completed" ? "completed" : "started";
      if (previous && (previous.state !== "started" || previous.state === state)) return run;
      const step: Activity = { id: item.id, kind: item.kind, state };
      const activity = previous
        ? run.activity.map((entry) => entry.id === step.id ? step : entry)
        : [...run.activity, step];
      return { ...run, activity, phase: "work" };
    }
  }
}

export function draftMetadata(source: string) {
  const template = document.createElement("template");
  const headEnd = source.search(/<\/head\s*>/i);
  template.innerHTML = headEnd < 0 ? source : source.slice(0, headEnd);
  return {
    name: template.content.querySelector("title")?.textContent?.trim().slice(0, 120) ?? "",
    summary: template.content.querySelector<HTMLMetaElement>('meta[name="studio-change"]')?.content.trim().slice(0, 240) ?? "",
  };
}

const sweepWidth = 48;
const sweepSpeed = 90;
const sweepPause = 1000;

function StepMessage({ text, active }: { text: string; active: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!active || !node) return;
    const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
    let animation: Animation | undefined;
    let measuredWidth = 0;

    function update() {
      if (!node) return;
      const width = reducedMotion.matches ? 0 : node.getBoundingClientRect().width;
      if (width === measuredWidth) return;
      measuredWidth = width;
      animation?.cancel();
      if (!width) return;
      const travel = 1000 * (width + sweepWidth) / sweepSpeed;
      const duration = travel + sweepPause;
      animation = node.animate([
        { backgroundPositionX: `-${sweepWidth}px`, offset: 0 },
        { backgroundPositionX: `${width}px`, offset: travel / duration },
        { backgroundPositionX: `${width}px`, offset: 1 },
      ], { duration, easing: "linear", iterations: Infinity });
    }

    update();
    const resize = new ResizeObserver(update);
    resize.observe(node);
    reducedMotion.addEventListener("change", update);
    return () => {
      resize.disconnect();
      reducedMotion.removeEventListener("change", update);
      animation?.cancel();
    };
  }, [active, text]);

  return <span ref={ref} className={active ? "flow-text on" : "flow-text"}>{text}</span>;
}

function ActivityList({ steps, running }: { steps: readonly Activity[]; running: boolean }) {
  const current = running ? steps.reduce<Activity | undefined>(
    (active, step) => step.state === "started" ? step : active,
    undefined,
  ) : undefined;
  return (
    <ul className="agent-activity">
      {steps.map((step) => (
        <li key={step.id} data-state={step.state}>
          <ThoughtChainItem>
            <StepMessage text={activityNames[step.kind]} active={step === current} />
            {step.state === "completed" && <span className="agent-sr">已完成</span>}
            {step.state === "started" && !running && " · 未完成"}
            {step.state === "failed" && " · 失败"}
          </ThoughtChainItem>
        </li>
      ))}
    </ul>
  );
}

function activePhase(turn: AgentTurn, live?: LiveTurn): ProgressPhase {
  if (turn.result.state === "ready") return "pack";
  if (turn.result.state !== "running") return turn.phase ?? "work";
  if (live?.packing) return "pack";
  return live?.phase ?? (live?.activity.length ? "work" : "read");
}

export function AgentExchange({ turn, live, versions, activeId, previewState, disabled, select }: {
  turn: AgentTurn;
  live?: LiveTurn;
  versions: readonly { id: string; number: number }[];
  activeId?: string;
  previewState?: "loading" | "failed" | "ready";
  disabled: boolean;
  select: (index: number) => void;
}) {
  const { result, input } = turn;
  const ready = result.state === "ready";
  const running = result.state === "running";
  const stopped = result.state === "stopped" || result.state === "interrupted";
  const selected = ready && activeId === result.versionId;
  const previewFailed = selected && previewState === "failed";
  const previewLoading = selected && previewState === "loading";
  const versionIndex = ready ? versions.findIndex((version) => version.id === result.versionId) : -1;
  const phase = activePhase(turn, live);
  const steps = (running ? live?.activity : undefined) ?? turn.activity;
  const status = stopped ? "stopped" : previewFailed || result.state === "failed" ? "failed"
    : running || previewLoading ? "active" : "done";

  const readTitle = input?.version ? "读取草稿" : "整理需求";
  const workTitle = result.state === "answered" || live?.answer ? "回答问题" : !input && !turn.phase && !running ? "处理记录" : input?.version ? "调整组件" : "制作组件";
  const packTitle = ready && !previewLoading
    ? `${versionIndex >= 0 ? "草稿 v" : "已生成 v"}${result.number}`
    : "整理草稿";
  const showRead = phase === "read" || Boolean(input || turn.phase || live);
  const showWork = phase !== "read" && (!ready || Boolean(input) || steps.length > 0 || turn.phase === "pack");
  const workRunning = running && phase === "work";
  const packMessage = previewFailed ? "预览失败" : previewLoading ? "载入预览"
    : ready ? selected && previewState === "ready" ? "已生成预览" : "已生成草稿"
    : "准备预览";

  return (
    <article className="agent-exchange">
      <p className="agent-message" data-studio-content="user">{turn.brief}</p>
      <ThoughtChain>
        {showRead && (
          <ThoughtChainStep title={readTitle} status={phase === "read" ? status : "done"} expanded={phase === "read" && !stopped}>
            <ThoughtChainItem>
              <StepMessage
                text={input?.version ? `载入草稿 v${input.version}` : "读取制作要求"}
                active={running && phase === "read"}
              />
            </ThoughtChainItem>
            {Boolean(input?.frames) && <ThoughtChainItem>{input?.frames} 张参考图</ThoughtChainItem>}
            {input?.annotations?.length ? input.annotations.map((note, i) => (
              <ThoughtChainItem key={i}><span data-studio-content="user">{i + 1}. {note.text}</span></ThoughtChainItem>
            )) : input?.annotated && <ThoughtChainItem>定位画布标注</ThoughtChainItem>}
          </ThoughtChainStep>
        )}
        {showWork && (
          <ThoughtChainStep title={workTitle} status={phase === "work" ? status : "done"} expanded={phase === "work" && !stopped && result.state !== "answered"}>
            {(input?.provider || steps.length > 0 || workRunning) && (
              <>
                {input?.provider && <ThoughtChainItem>{input.provider}</ThoughtChainItem>}
                {steps.length > 0 && <ActivityList steps={steps} running={workRunning} />}
                {workRunning && !live?.answer && !steps.some(step => step.state === "started") && (
                  <ThoughtChainItem><StepMessage text={live?.nativePhase === "checking" ? "检查候选稿" :
                    live?.nativePhase === "repairing" ? "修复候选稿" : live?.receiving ? "接收回复" : "等待模型回复"} active /></ThoughtChainItem>
                )}
              </>
            )}
          </ThoughtChainStep>
        )}
        {phase === "pack" && (
          <ThoughtChainStep
            title={packTitle}
            status={status}
            expanded={status === "active" || status === "failed"}
            statusLabel={previewFailed ? "预览失败" : previewLoading ? "正在加载预览" : undefined}
            action={ready && !previewLoading && versionIndex >= 0 && (
              <button
                type="button"
                className="agent-conversation-draft"
                disabled={disabled}
                title={`预览草稿 v${result.number}`}
                aria-label={`预览草稿 v${result.number}`}
                aria-pressed={selected && previewState === "ready"}
                onClick={() => select(versionIndex)}
              >
                <ArrowUpRight size={15} aria-hidden="true" />
              </button>
            )}
          >
            <ThoughtChainItem><StepMessage text={packMessage} active={status === "active"} /></ThoughtChainItem>
          </ThoughtChainStep>
        )}
      </ThoughtChain>
      {(result.state === "answered" || (running && live?.answer)) && (
        <p className="agent-reply flow-answer" data-studio-content="assistant">
          {result.state === "answered" ? result.answer : live?.answer}
        </p>
      )}
      {ready && !previewLoading && result.summary && (
        <p className="agent-reply flow-answer" data-studio-content="assistant">{result.summary}</p>
      )}
      {running && (
        <span className="agent-sr" role="status">{phase === "read" ? readTitle : phase === "work" ? workTitle : packTitle}</span>
      )}
      {stopped && (
        <p className="agent-result" role="status">{result.state === "stopped" ? "已停止" : "生成已中断"}</p>
      )}
    </article>
  );
}
