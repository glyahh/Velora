import { useEffect, useLayoutEffect, useRef } from "react";
import fragment from "./horizon.frag?raw";
import "./horizon.css";

export const entranceMs = 1795;

async function createRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
  if (!gl) return;
  const program = gl.createProgram();
  if (!program) return;
  const vertex = `#version 300 es
    void main(){
      vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
      gl_Position=vec4(p,0.,1.);
    }`;
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) { gl.deleteProgram(program); return; }
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  gl.linkProgram(program);
  // LINK_STATUS can stall WebView2 until the GPU compiler finishes.
  while (parallel && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
    await new Promise(requestAnimationFrame);
  }
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { gl.deleteProgram(program); return; }
  gl.useProgram(program);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const time = uniform("time"), travel = uniform("travel"), proximity = uniform("proximity");
  const size = uniform("size"), radius = uniform("radius"), center = uniform("center");
  return {
    resize(width: number, height: number) {
      const narrow = width < 680;
      const scale = Math.min(width / (narrow ? 460 : 960), height / (narrow ? 620 : 600));
      const ratio = Math.min(devicePixelRatio, Math.sqrt(850000 / (width * height)));
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(size, canvas.width, canvas.height);
      gl.uniform1f(radius, scale * ratio);
      gl.uniform1f(center, narrow ? .32 : .346);
    },
    draw(seconds: number, distance: number, hover: number) {
      gl.uniform1f(time, seconds);
      gl.uniform1f(travel, distance);
      gl.uniform1f(proximity, hover);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}

// Keep one context per window. Nothing is painted while the canvas is detached.
let horizon: { canvas: HTMLCanvasElement; ready: ReturnType<typeof createRenderer> } | undefined;
function prepare() {
  if (!horizon) {
    const canvas = document.createElement("canvas");
    horizon = { canvas, ready: createRenderer(canvas) };
    canvas.addEventListener("webglcontextlost", () => {
      if (horizon?.canvas === canvas) horizon = undefined;
    }, { once: true });
  }
  return horizon;
}

export function warmHorizon() {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const id = requestIdleCallback(() => {
    if (!document.hidden) prepare();
  });
  return () => cancelIdleCallback(id);
}

export function AgentHorizon({ entering, arriving }: { entering: boolean; arriving: boolean }) {
  const container = useRef<HTMLDivElement>(null);
  const start = useRef(arriving ? performance.now() : null);
  const departure = useRef(0);
  useEffect(() => {
    departure.current = entering ? performance.now() : 0;
  }, [entering]);

  useLayoutEffect(() => {
    const host = container.current!;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const { canvas: surface, ready } = motion.matches
      ? { canvas: document.createElement("canvas"), ready: undefined }
      : prepare();
    host.append(surface);
    let renderer: Awaited<ReturnType<typeof createRenderer>>;
    let frame = 0, last = 0, time = 1.72, hover = 0, target = 0;
    let alive = true;
    function paint(now: number) {
      if (!renderer || document.hidden || motion.matches) return;
      const progress = departure.current ? Math.max(0, now - departure.current) / entranceMs : 0;
      if (progress > .7) return;
      const dt = now - last;
      if (start.current !== null && (progress || now - start.current >= 1720)) {
        start.current = null;
        time = 1.72;
      }
      if (start.current !== null) time = Math.max(0, (now - start.current) / 1000);
      if (start.current !== null || progress || dt >= 1000 / 24 || !last) {
        if (!progress && start.current === null) {
          time += Math.min(.08, dt / 1000);
          hover += (target - hover) * .24;
        }
        last = now;
        renderer.draw(time, progress, hover);
        surface.dataset.ready = "true";
        delete surface.dataset.fallback;
      }
      frame = requestAnimationFrame(paint);
    }
    function initialize() {
      if (motion.matches || document.hidden) return;
      if (!renderer) return;
      const { clientWidth, clientHeight } = surface;
      if (clientWidth && clientHeight) {
        renderer.resize(clientWidth, clientHeight);
        last = 0;
        paint(performance.now());
      }
    }
    function update() {
      cancelAnimationFrame(frame);
      if (motion.matches) start.current = null;
      frame = requestAnimationFrame(initialize);
    }
    async function attach(task: ReturnType<typeof createRenderer>) {
      const result = await task;
      if (!alive) return;
      renderer = result;
      if (!renderer) surface.dataset.fallback = "true";
      update();
    }
    function restore() {
      void attach(createRenderer(surface));
    }
    if (ready) void attach(ready);
    else {
      surface.dataset.fallback = "true";
      motion.addEventListener("change", restore, { once: true });
    }
    function lost(event: Event) {
      event.preventDefault();
      cancelAnimationFrame(frame);
      renderer = undefined;
      delete surface.dataset.ready;
      surface.dataset.fallback = "true";
    }
    function move(e: PointerEvent) {
      const dx = e.clientX - innerWidth / 2;
      const dy = e.clientY - innerHeight * (innerWidth < 680 ? .32 : .346);
      target = Math.max(0, 1 - Math.hypot(dx, dy) / 240);
    }
    const observer = new ResizeObserver(update);
    observer.observe(surface);
    window.addEventListener("pointermove", move);
    document.addEventListener("visibilitychange", update);
    motion.addEventListener("change", update);
    surface.addEventListener("webglcontextlost", lost);
    surface.addEventListener("webglcontextrestored", restore);
    return () => {
      observer.disconnect();
      window.removeEventListener("pointermove", move);
      document.removeEventListener("visibilitychange", update);
      motion.removeEventListener("change", update);
      motion.removeEventListener("change", restore);
      surface.removeEventListener("webglcontextlost", lost);
      surface.removeEventListener("webglcontextrestored", restore);
      cancelAnimationFrame(frame);
      alive = false;
      surface.remove();
      delete surface.dataset.ready;
    };
  }, []);

  return <div className="agent-horizon" aria-hidden="true">
    <div ref={container} />
  </div>;
}
