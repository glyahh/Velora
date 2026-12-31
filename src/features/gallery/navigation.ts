import { flushSync } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";

export function useNavigation(blocked: boolean) {
  const [pinned, setPinned] = useState(true);
  const [peek, setPeek] = useState(false);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (pinned || blocked) {
      setPeek(false);
      return;
    }
    let peeking = false;
    let opening: number | undefined;
    let closing: number | undefined;
    const cancelOpen = () => {
      clearTimeout(opening);
      opening = undefined;
    };
    const cancelClose = () => {
      clearTimeout(closing);
      closing = undefined;
    };
    const close = () => {
      cancelOpen();
      cancelClose();
      peeking = false;
      setPeek(false);
    };
    const leave = () => {
      cancelOpen();
      if (peeking && closing === undefined)
        closing = window.setTimeout(() => {
          closing = undefined;
          if (!panel.current?.querySelector(":focus-visible")) close();
        }, 220);
    };
    function move(event: PointerEvent) {
      if (
        event.pointerType !== "mouse" ||
        event.buttons ||
        document.querySelector("dialog[open]")
      ) {
        cancelOpen();
        return;
      }
      if (peeking) {
        if (event.clientX <= 224) cancelClose();
        else leave();
      } else if (event.clientX < 12 && event.clientY >= 52) {
        if (opening === undefined)
          opening = window.setTimeout(() => {
            opening = undefined;
            peeking = true;
            setPeek(true);
          }, 160);
      } else cancelOpen();
    }
    function key(event: KeyboardEvent) {
      if (peeking && event.key === "Escape" && !event.isComposing && !event.defaultPrevented) {
        event.preventDefault();
        close();
        document.querySelector<HTMLButtonElement>('[aria-controls="library-navigation"]')?.focus();
      }
    }
    const focusOut = (event: FocusEvent) => {
      if (
        peeking &&
        event.target instanceof Node &&
        panel.current?.contains(event.target) &&
        (!(event.relatedTarget instanceof Node) || !panel.current.contains(event.relatedTarget))
      )
        leave();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("blur", close);
    document.addEventListener("keydown", key);
    window.addEventListener("focusout", focusOut);
    document.documentElement.addEventListener("pointerleave", leave);
    return () => {
      cancelOpen();
      cancelClose();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("blur", close);
      document.removeEventListener("keydown", key);
      window.removeEventListener("focusout", focusOut);
      document.documentElement.removeEventListener("pointerleave", leave);
    };
  }, [blocked, pinned]);
  return { pin: pinned, open: pinned || (!blocked && peek), setPinned, panel };
}

type StudioView = "home" | "library" | "agent";

function viewFromHash(): StudioView {
  if (location.hash === "#/agent") return "agent";
  if (location.hash === "#/library") return "library";
  return "home";
}

let currentTransition: ViewTransition | undefined;

function transitionAgent(open: boolean, change: () => void) {
  const root = document.documentElement;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  if (!document.startViewTransition || motion.matches || document.hidden) return change();
  const button = () => document.querySelector(".studio-agent-link:not([hidden])")?.getBoundingClientRect();
  const trigger = open ? document.querySelector("dialog[open] button[value=create]")?.getBoundingClientRect() : undefined;
  let anchor = open ? trigger ?? button() : undefined;
  root.dataset.agentTransition = open ? "open" : "close";
  const transition = document.startViewTransition(() => {
    flushSync(change);
    if (!open) anchor = button();
  });
  currentTransition = transition;
  const skip = () => transition.skipTransition();
  motion.addEventListener("change", skip);
  window.addEventListener("resize", skip);
  void transition.ready.then(() => {
    if (!anchor || motion.matches) return skip();
    const { left, width, top, bottom } = anchor;
    if (trigger) {
      const x=left + width/2, y=(top+bottom)/2;
      const radius=Math.ceil(Math.hypot(Math.max(x,innerWidth-x),Math.max(y,innerHeight-y)));
      const circle=(r:number)=>"circle("+r+"px at "+x+"px "+y+"px)";
      root.animate([{clipPath:circle(0)},{clipPath:circle(radius)}],{
        duration:690, easing:"cubic-bezier(.45,0,.18,1)",fill:"both",
        pseudoElement:"::view-transition-new(root)",
      });
      return;
    }
    const columns = innerWidth < 680 ? 6 : 10;
    const origin = (left + width / 2) / innerWidth;
    const ease = (x: number) => 1 - (1 - Math.min(1, Math.max(0, x))) ** 2.85;
    const steps = 42;
    const frames = Array.from({ length: steps + 1 }, (_, i) => {
      const time = .69 * (open ? i / steps : (1 - i / steps) ** 1.25);
      const spread = ease(time / .305);
      const x = (j: number) => (left + width * j / columns) * (1 - spread) + innerWidth * j / columns * spread;
      const y = top * (1 - ease(time / .24));
      const points = [`${x(0)}px ${y}px`];
      for (let j = 0; j < columns; j++) {
        const offset = Math.abs((j + .5) / columns - origin);
        const edge = bottom + (innerHeight - bottom) * ease((time - .043 - .29 * offset) / .38);
        points.push(`${x(j)}px ${edge}px`, `${x(j + 1)}px ${edge}px`);
      }
      points.push(`${x(columns)}px ${y}px`);
      return { clipPath: `polygon(${points.join(",")})` };
    });
    root.animate(frames, {
      duration: open ? 690 : 610, fill: "both",
      pseudoElement: open ? "::view-transition-new(root)" : "::view-transition-old(root)",
    });
  }, (error: unknown) => {
    if (!(error instanceof DOMException && error.name === "AbortError")) console.warn(error);
  });
  void transition.finished.finally(() => {
    motion.removeEventListener("change", skip);
    window.removeEventListener("resize", skip);
    if (currentTransition === transition) {
      currentTransition = undefined;
      delete root.dataset.agentTransition;
    }
  });
}

export function useStudioRoute() {
  const [view, display] = useState<StudioView>(() =>
    history.state?.fromWelcome && viewFromHash() === "library" ? "home" : viewFromHash(),
  );
  const beforeLeave = useRef<(() => Promise<boolean>) | null>(null);
  const navigate = useCallback(async (next: StudioView, animateAgent = false) => {
    if (next !== "agent" && beforeLeave.current && !await beforeLeave.current()) {
      history.replaceState(null, "", "#/agent");
      return;
    }
    if (viewFromHash() !== next) {
      const url = next === "home" ? location.pathname + location.search : "#/" + next;
      const fromWelcome = next === "library" && viewFromHash() === "home";
      history.pushState({ fromWelcome }, "", url);
    }
    if (animateAgent) transitionAgent(next === "agent", () => display(next));
    else display(next);
  }, []);
  useEffect(() => {
    if (history.state?.fromWelcome && viewFromHash() === "library") {
      history.replaceState(null, "", location.pathname + location.search);
    }
    const changed = () => void navigate(viewFromHash());
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, [navigate]);
  return { view, navigate, beforeLeave };
}
