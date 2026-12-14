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
      if (peeking && event.key === "Escape") {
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
    window.addEventListener("keydown", key);
    window.addEventListener("focusout", focusOut);
    document.documentElement.addEventListener("pointerleave", leave);
    return () => {
      cancelOpen();
      cancelClose();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", key);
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

export function useStudioRoute() {
  // A normal launch starts at welcome. Explicit library links reopen directly.
  const [view, display] = useState<StudioView>(() =>
    history.state?.fromWelcome && viewFromHash() === "library" ? "home" : viewFromHash(),
  );
  const beforeLeave = useRef<(() => Promise<boolean>) | null>(null);
  const navigate = useCallback(async (next: StudioView) => {
    if (next !== "agent" && beforeLeave.current && !await beforeLeave.current()) {
      history.replaceState(null, "", "#/agent");
      return;
    }
    if (viewFromHash() !== next) {
      const url = next === "home" ? location.pathname + location.search : "#/" + next;
      const fromWelcome = next === "library" && viewFromHash() === "home";
      history.pushState({ fromWelcome }, "", url);
    }
    display(next);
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
