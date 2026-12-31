import { useEffect, useRef } from "react";

type Point = { x: number; y: number; time: number; burst: boolean };

function glow(stops: [number, string][]) {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 128;
  const ctx = tile.getContext("2d")!;
  const gradient = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, color] of stops) gradient.addColorStop(at, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 128, 128);
  return tile;
}

export function WaitingSky({ image }: { image: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const photo = new Image();
    photo.src = image;
    const brush = glow([[0, "#fff"], [.28, "#fffb"], [1, "#fff0"]]);
    const light = glow([[0, "#fff"], [.055, "#fff9ec"], [.13, "#ffdca737"], [.37, "#ffbe8a0d"], [1, "#ffbe8a00"]]);
    const ice = glow([[0, "#fff"], [.055, "#f2f9ff"], [.13, "#badbff40"], [.37, "#91aeff0f"], [1, "#91aeff00"]]);
    const stars = Array.from({ length: 560 }, () => ({
      x: Math.random(), y: Math.random(), size: Math.random() ** 5, angle: Math.random() * Math.PI * 2,
    }));
    const trail: Point[] = [];
    let width = 0, height = 0, frame = 0, timer = 0;
    let meteor = performance.now() + 650;
    let orbit = 0;
    let previous: Point | undefined;

    const paint = (now: number) => {
      clearTimeout(timer);
      frame = 0;
      if (!width || !height || document.hidden) return;
      const still = motion.matches;
      const radius = Math.min(116, width * .23, height * .26);
      ctx.clearRect(0, 0, width, height);
      // A frame can observe the new media preference before the change event.
      // Never freeze the old trail after the pointer has already left.
      if (still && !previous) trail.length = 0;
      if (!still) {
        while (trail.length && now - trail[0].time > 2600) trail.shift();
      }

      // The mask uses the same centered cover crop as the blurred background.
      if (trail.length && photo.naturalWidth) {
        for (const point of trail) {
          const age = still ? 0 : Math.max(0, now - point.time) / (point.burst ? 2600 : 1550);
          if (age >= 1) continue;
          const r = radius * (point.burst ? 1.55 : 1) * (1 - age * .45);
          ctx.globalAlpha = .76 * (1 - age) ** 2;
          ctx.drawImage(brush, point.x - r, point.y - r, r * 2, r * 2);
        }
        const scale = Math.max(width / photo.naturalWidth, height / photo.naturalHeight);
        const w = photo.naturalWidth * scale, h = photo.naturalHeight * scale;
        ctx.globalCompositeOperation = "source-in";
        ctx.globalAlpha = .5;
        ctx.drawImage(photo, (width - w) / 2, (height - h) / 2, w, h);
        ctx.globalCompositeOperation = "source-over";
      }

      ctx.fillStyle = "#f9edd7";
      const density = Math.min(stars.length, Math.round(width * height / 1250));
      for (let i = 0; i < density; i++) {
        const { x, y, size } = stars[i];
        ctx.globalAlpha = .11 + size * .54;
        const r = .7 + size;
        ctx.fillRect(x * width, y * height, r, r);
        if (size > .84) ctx.drawImage(i % 2 ? light : ice, x * width - 9, y * height - 9, 20, 20);
      }

      for (const point of trail) {
        const age = still ? .24 : Math.max(0, now - point.time) / (point.burst ? 2600 : 1550);
        if (age >= 1) continue;
        const count = point.burst ? 240 : 4;
        for (let i = 0; i < count; i++) {
          const seed = stars[(i + Math.floor(point.time)) % stars.length];
          const angle = point.burst
            ? i % 3 * Math.PI * 2 / 3 + seed.x * 4.8 + seed.angle * .15 - age * 3.2
            : seed.angle + age * 2;
          const distance = radius * (.05 + seed.x) * (point.burst ? 1.9 : .5) * Math.sqrt(age);
          const dx = Math.cos(angle) * distance;
          const x = point.x + dx;
          const y = point.y + Math.sin(angle) * distance * .6 - dx * .26;
          const r = 4 + seed.y ** 3 * 14;
          ctx.globalAlpha = (1 - age) ** 1.5;
          ctx.drawImage(i % 3 ? light : ice, x - r, y - r, r * 2, r * 2);
        }
      }

      if (still) return;
      const t = (now - meteor) / 1900;
      if (t >= 0 && t < 1) {
        const path = stars[orbit];
        const x = width * (.56 + .42 * path.x - .48 * t);
        const y = height * (.08 + .46 * path.y + .33 * t);
        const dx = width * .12, dy = height * .0825;
        const tail = ctx.createLinearGradient(x, y, x + dx, y - dy);
        tail.addColorStop(0, "#ffebce");
        tail.addColorStop(1, "#c3d9ff00");
        ctx.globalAlpha = Math.sin(Math.PI * t) * .72;
        ctx.strokeStyle = tail;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + dx, y - dy);
        ctx.stroke();
        ctx.drawImage(light, x - 14, y - 14, 28, 28);
      } else if (t >= 1) {
        orbit = (orbit + 1) % stars.length;
        meteor = now + 6000;
      }

      if (trail.length || now >= meteor) frame = requestAnimationFrame(paint);
      else timer = window.setTimeout(wake, meteor - now);
    };

    function wake() {
      if (!frame) frame = requestAnimationFrame(paint);
    }
    function reset() {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = 0;
      trail.length = 0;
      previous = undefined;
      meteor = performance.now() + 650;
      wake();
    }
    const resize = new ResizeObserver(([entry]) => {
      ({ width, height } = entry.contentRect);
      if (!width || !height) return;
      const ratio = Math.min(devicePixelRatio, 2, Math.sqrt(1800000 / (width * height)));
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      reset();
    });
    function trace(event: PointerEvent) {
      if (!event.isPrimary || event.button > 0) return;
      const burst = event.type === "pointerdown";
      const x = event.offsetX, y = event.offsetY, time = performance.now();
      const from = previous;
      const distance = from ? Math.hypot(x - from.x, y - from.y) : 0;
      if (from && !burst && distance < 6) return;
      if (motion.matches) trail.length = 0;
      else if (from && !burst && time - from.time < 120) {
        for (let d = 18; d < distance; d += 18) {
          trail.push({ x: from.x + (x - from.x) * d / distance, y: from.y + (y - from.y) * d / distance, time, burst });
        }
      }
      previous = { x, y, time, burst };
      trail.push(previous);
      if (trail.length > 90) trail.splice(0, trail.length - 90);
      meteor = time + 4500;
      wake();
    }
    function leave() {
      previous = undefined;
      if (motion.matches) reset();
    }
    const events = new AbortController();
    const { signal } = events;
    resize.observe(canvas);
    photo.addEventListener("load", wake, { signal });
    motion.addEventListener("change", reset, { signal });
    document.addEventListener("visibilitychange", reset, { signal });
    canvas.addEventListener("pointermove", trace, { signal });
    canvas.addEventListener("pointerdown", trace, { signal });
    canvas.addEventListener("pointerleave", leave, { signal });
    return () => {
      events.abort();
      resize.disconnect();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [image]);
  return <canvas className="agent-waiting-sky" ref={ref} aria-hidden="true" />;
}
