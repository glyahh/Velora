import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";
import { reportFailure } from "@/components/studio/FailureNotice";
import type { Activity, LiveTurn } from "./AgentConversation";
import type { NativePhase } from "./nativeAgent";

type GenerationEvent = {
  id: string;
  stage: "read.started" | "work.started" | "turn.started" | "item.started" | "item.completed" | "turn.completed" | "output.started" | "answer.preview";
  answer?: string;
  item?: { id: string; kind: Activity["kind"]; failed?: boolean } | null;
};

function receiveProgress(run: LiveTurn, event: GenerationEvent): LiveTurn {
  if (event.id !== run.id || run.phase === "pack" || run.stopping || run.nativePhase === "checking") return run;
  switch (event.stage) {
    case "output.started":
      return run.receiving ? run : { ...run, phase: "work", receiving: true };
    case "answer.preview":
      if (!event.answer || event.answer === run.answer) return run;
      return { ...run, phase: "work", receiving: true, answer: event.answer };
    case "read.started":
      return run;
    case "work.started":
    case "turn.started":
      return run.phase === "work" ? run : { ...run, phase: "work" };
    case "turn.completed":
      return { ...run, phase: "pack" };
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

type Job = { turn: LiveTurn; controller: AbortController; timeout?: number };

export function useGeneration() {
  const active = useRef<Job | undefined>(undefined);
  const [live, setLive] = useState<LiveTurn>();

  function update(job: Job, turn: LiveTurn) {
    if (active.current !== job || job.turn === turn) return;
    job.turn = turn;
    setLive(turn);
  }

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
      void invoke("cancel_generation", { id: job.turn.id }).catch(() => undefined);
    };
  }, []);

  function stop() {
    const job = active.current;
    if (!job || job.turn.stopping) return;
    update(job, { ...job.turn, stopping: true, answer: undefined });
    job.controller.abort();
    void invoke("cancel_generation", { id: job.turn.id }).catch(error => {
      if (active.current === job) reportFailure("操作失败", error);
    });
  }

  function begin(id: string, native: boolean) {
    if (active.current) return;
    const job: Job = { turn: { id, activity: [], phase: "read" }, controller: new AbortController() };
    active.current = job;
    setLive(job.turn);
    if (native) {
      job.timeout = window.setTimeout(() => {
        job.controller.abort(new Error("本轮已超时，原稿已保留"));
        void invoke("cancel_generation", { id }).catch(error => reportFailure("操作失败", error));
      }, 300000);
    }
    return {
      signal: job.controller.signal,
      current: () => active.current === job ? job.turn : undefined,
      onPhase(nativePhase: NativePhase) {
        if (job.turn.stopping) return;
        update(job, { ...job.turn, phase: "work", nativePhase, answer: undefined, receiving: false });
      },
      finish() {
        if (active.current !== job) return;
        clearTimeout(job.timeout);
        active.current = undefined;
        setLive(undefined);
      },
    };
  }
  return { live, begin, stop };
}
