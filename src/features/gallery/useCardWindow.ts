import { useLayoutEffect, useRef, useState, type RefObject } from "react";

// CSS owns the column count and card sizes. Keep the arrival image mounted even
// when it falls outside the visible rows so the portal has a real destination.
export function useCardWindow(scroller: RefObject<HTMLDivElement | null>, count: number,
  view: string, mode: string, category: string, sample: number, retained: number) {
  const grid = useRef<HTMLUListElement>(null);
  const [range, setRange] = useState({ first: 0, end: 24, columns: 1, height: 0 });
  const virtual = count > 48;
  useLayoutEffect(() => {
    const list = grid.current;
    const area = scroller.current;
    if (!list || !area || !virtual) return;
    let columns = 1, height = 0, step = 1, top = 0;
    function update() {
      if (!area || !height) return;
      const y = Math.max(0, area.scrollTop - top);
      const first = Math.min(Math.max(0, Math.floor(y / step) - 2) * columns,
        Math.max(0, Math.floor((count - 1) / columns) - 1) * columns);
      const end = Math.max(first + columns, (Math.ceil((y + area.clientHeight) / step) + 2) * columns);
      setRange(old => old.first === first && old.end === end && old.columns === columns && old.height === height
        ? old : { first, end, columns, height });
    }
    function measure() {
      if (!list || !area || !list.clientWidth) return;
      const style = getComputedStyle(list);
      columns = Number(style.getPropertyValue("--card-columns"));
      height = list.querySelector<HTMLElement>(".asset-card")?.offsetHeight ?? 0;
      step = height + parseFloat(style.rowGap);
      top = parseFloat(getComputedStyle(area).paddingTop);
      update();
    }
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(area);
    resize.observe(list);
    area.addEventListener("scroll", update, { passive: true });
    return () => {
      resize.disconnect();
      area.removeEventListener("scroll", update);
    };
  }, [view, mode, category, count, virtual, scroller]);

  const {first, end, columns, height} = range;
  const slots = [];
  if (!virtual) {
    for (let i = 0; i < count; i++) slots.push(i);
  } else {
    for (let i = Math.min(first, count - 1); i < Math.min(count, end); i++) slots.push(i);
    for (const i of [sample, retained]) if (i >= 0 && !slots.includes(i)) slots.push(i);
    slots.sort((a,b) => a - b);
  }
  const style = virtual && height ? {
    gridTemplateRows: "repeat(" + Math.ceil(count / columns) + ", " + height + "px)",
    flexShrink: 0, overflowAnchor: "none" as const,
  } : undefined;
  const placement = (index: number) => style ? {
    gridColumnStart: `calc(1 + mod(${index}, var(--card-columns)))`,
    gridRowStart: 1 + Math.floor(index / columns),
  } : undefined;
  return { grid, slots, style, placement };
}
