import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { reportFailure } from "@/components/studio/StudioNotice";
import type { LiveTurn, ProgressStep } from "./AgentConversation";
import type { NativePhase } from "./nativeAgent";

const observed = {
  color:["style","设置配色与背景"],type:["style","调整文字样式"],mobile:["style","适配不同屏幕"],motion:["style","编排过渡与动效"],
  nav:["layout","搭建导航区域"],section:["layout","划分内容区域"],graphic:["layout","绘制图形元素"],controls:["layout","放置操作控件"],
  click:["interaction","编写点击响应"],keyboard:["interaction","接入键盘响应"],pointer:["interaction","处理指针移动"],
  touch:["interaction","接入触摸响应"],scroll:["interaction","处理滚动事件"],animation:["interaction","编排逐帧动画"],
  input:["interaction","处理输入与提交"],resize:["interaction","响应窗口变化"],
} as const;

type GenerationEvent = {
  facts?: (keyof typeof observed)[];
  chars?: number;
  id: string;
  stage: "draft.detail" | "work.connected" | "work.accepted" | "work.started" | "turn.started" | "design.direction" | "output.started" | "answer.preview"
    | "draft.started" | "draft.style" | "draft.layout" | "draft.interaction" | "draft.content";
  answer?: string;
  direction?: string;
};

function advance(run: LiveTurn, step: ProgressStep): LiveTurn {
  return run.steps.includes(step) ? run : { ...run, steps: [...run.steps, step] };
}

function receiveProgress(run: LiveTurn, event: GenerationEvent): LiveTurn {
  const current = run.steps.at(-1);
  if (event.id !== run.id || run.stopping || current === "check" || current === "refine" || current === "recheck") return run;
  const draftStarted = run.steps.includes("draft");
  if(event.stage==="work.connected" || event.stage==="work.accepted"){
    if(draftStarted || current==="observe")return run;
    const label=event.stage==="work.connected"?"已连接 Codex":"模型开始处理要求";
    const work=run.details?.work??[];
    if(work.includes(label))return run;
    return {...advance(run,"work"),details:{...run.details,work:[...work,label]}};
  }
  if (event.stage === "draft.detail") {
    if (!event.chars || !event.facts || current==="observe") return run;
    let next=advance(run,"draft");
    const details={...run.details};
    for(const key of event.facts){
      if(!Object.hasOwn(observed,key))continue;
      const [step,label]=observed[key];
      const list=details[step]??[];
      if(list.includes(label))continue;
      if(!next.steps.includes("interaction") && !(step==="style" && next.steps.includes("layout"))) next=advance(next,step);
      const group=next.steps.includes(step)?step:next.steps.at(-1)!;
      details[group]=[...(details[group]??[]),label];
    }
    return {...next,details,chars:event.chars,draftReceivedAt:performance.now()};
  }
  switch (event.stage) {
    case "draft.started":
      return draftStarted ? run : { ...advance(run, "draft"), draftReceivedAt: performance.now() };
    case "draft.style":
      if (run.steps.includes("layout") || run.steps.includes("style")) return run;
      return { ...advance(advance(run, "draft"), "style"), draftReceivedAt: performance.now() };
    case "draft.layout":
      if (run.steps.includes("layout")) return run;
      return { ...advance(advance(run, "draft"), "layout"), draftReceivedAt: performance.now() };
    case "draft.interaction":
      if (run.steps.includes("interaction")) return run;
      return { ...advance(advance(run, "draft"), "interaction"), draftReceivedAt: performance.now() };
    case "draft.content":
      return draftStarted ? { ...run, draftReceivedAt: performance.now() } : run;
    case "design.direction":
      if (!event.direction || run.direction || draftStarted || current === "output") return run;
      return { ...advance(advance(run, "work"), "direction"), direction: event.direction };
    case "output.started":
      return draftStarted ? run : advance(run, "output");
    case "answer.preview":
      if (draftStarted || !event.answer || event.answer === run.answer) return run;
      return { ...advance(run, "output"), answer: event.answer };
    case "work.started":
    case "turn.started":
      return draftStarted || current === "output" || current === "direction" ? run : advance(run, "work");
    default:
      return run;
  }
}

type Job = { turn: LiveTurn; controller: AbortController; modelStarted: boolean; timeout?: number };

export function useGeneration() {
  const active = useRef<Job | undefined>(undefined);
  const [live, setLive] = useState<LiveTurn>();

  const update = useCallback((job: Job, turn: LiveTurn) => {
    if (active.current !== job || job.turn === turn) return;
    job.turn = turn;
    setLive(turn);
  }, []);

  useEffect(() => {
    let listening = true;
    const subscription = isTauri() && listen<GenerationEvent>("studio-generation", ({ payload }) => {
      const job = active.current;
      if (listening && job) update(job, receiveProgress(job.turn, payload));
    });
    return () => {
      listening = false;
      if (subscription) void subscription.then(unlisten => unlisten()).catch(() => undefined);
      const job = active.current;
      if (!job) return;
      active.current = undefined;
      clearTimeout(job.timeout);
      job.controller.abort();
      if (job.modelStarted) void invoke("cancel_generation", { id: job.turn.id }).catch(() => undefined);
    };
  }, [update]);

  const stop = useCallback(() => {
    const job = active.current;
    if (!job || job.turn.stopping) return;
    update(job, { ...job.turn, stopping: true, answer: undefined });
    job.controller.abort();
    if (job.modelStarted) void invoke("cancel_generation", { id: job.turn.id }).catch(error => {
      if (active.current === job) reportFailure("操作失败", error);
    });
  }, [update]);

  const stopReferenceRead = useCallback(() => {
    const job = active.current;
    if (job && !job.modelStarted && job.turn.steps.at(-1) === "reference") stop();
  }, [stop]);

  function begin(id: string, native: boolean, steps: readonly ProgressStep[]) {
    if (active.current) return;
    const job: Job = { turn: { id, steps }, controller: new AbortController(), modelStarted: false };
    active.current = job;
    setLive(job.turn);
    if (native) {
      job.timeout = window.setTimeout(() => {
        job.controller.abort(new Error("本轮已超时，原稿已保留"));
        if (job.modelStarted) void invoke("cancel_generation", { id }).catch(error => reportFailure("操作失败", error));
      }, 300000);
    }
    return {
      signal: job.controller.signal,
      current: () => active.current === job ? job.turn : undefined,
      startModel() { job.modelStarted = true; },
      progress(step: ProgressStep) {
        if (!job.controller.signal.aborted) update(job, advance(job.turn, step));
      },
      onPhase(phase: NativePhase) {
        if (job.turn.stopping) return;
        const step = phase === "repairing" ? "refine" : job.turn.steps.includes("refine") ? "recheck" : "check";
        update(job, { ...advance(job.turn, step), answer: undefined });
      },
      finish() {
        if (active.current !== job) return;
        clearTimeout(job.timeout);
        active.current = undefined;
        setLive(undefined);
      },
    };
  }
  return { live, begin, stop, stopReferenceRead };
}
