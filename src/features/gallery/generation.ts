import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { reportFailure } from "@/components/studio/StudioNotice";
import type { LiveTurn, ProgressStep } from "./AgentConversation";
import type { NativePhase } from "./nativeAgent";

type GenerationEvent = {
  id: string;
  stage: "work.started" | "turn.started" | "design.direction" | "output.started" | "answer.preview"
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
      return { ...advance(advance(advance(run, "draft"), "layout"), "interaction"), draftReceivedAt: performance.now() };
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
