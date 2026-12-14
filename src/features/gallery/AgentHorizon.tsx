import { useEffect, useRef } from "react";
import fragment from "./horizon.frag?raw";
import "./horizon.css";

export const entranceMs = 1795;

function createRenderer(canvas: HTMLCanvasElement) {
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
  gl.linkProgram(program);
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
    dispose() {
      gl.useProgram(null);
      gl.deleteProgram(program);
    },
  };
}

export function AgentHorizon({ entering }: { entering: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const departure = useRef(0);
  useEffect(() => {
    departure.current = entering ? performance.now() : 0;
  }, [entering]);

  useEffect(() => {
    const surface = canvas.current!;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let renderer: ReturnType<typeof createRenderer>;
    let frame = 0, last = 0, time = 0, hover = 0, target = 0;
    const stage = surface.closest(".studio-agent")!;
    const covered = () => !!stage.querySelector("dialog[open], .engine-board");
    function paint(now: number) {
      if (!renderer || document.hidden || motion.matches) return;
      const progress = departure.current ? Math.max(0, now - departure.current) / entranceMs : 0;
      if (progress > .7) return;
      const dt = now - last;
      if (progress || dt >= 1000 / 24 || !last) {
        if (!progress) {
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
      if (motion.matches || document.hidden || covered()) return;
      renderer ??= createRenderer(surface);
      const { clientWidth, clientHeight } = surface;
      if (!renderer) surface.dataset.fallback = "true";
      if (renderer && clientWidth && clientHeight) {
        renderer.resize(clientWidth, clientHeight);
        last = 0;
        frame = requestAnimationFrame(paint);
      }
    }
    function update() {
      cancelAnimationFrame(frame);
      // Paint the poster before creating a WebGL context and compiling shaders.
      frame = requestAnimationFrame(initialize);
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
    const dialogs = new MutationObserver(records => {
      if (records.some(record => record.type === "attributes" ||
        [...record.addedNodes, ...record.removedNodes].some(node =>
          node instanceof Element && node.matches(".engine-board, dialog")))) update();
    });
    dialogs.observe(stage, { childList: true, subtree: true, attributes: true, attributeFilter: ["open"] });
    window.addEventListener("pointermove", move);
    document.addEventListener("visibilitychange", update);
    motion.addEventListener("change", update);
    surface.addEventListener("webglcontextlost", lost);
    surface.addEventListener("webglcontextrestored", update);
    return () => {
      dialogs.disconnect();
      observer.disconnect();
      window.removeEventListener("pointermove", move);
      document.removeEventListener("visibilitychange", update);
      motion.removeEventListener("change", update);
      surface.removeEventListener("webglcontextlost", lost);
      surface.removeEventListener("webglcontextrestored", update);
      cancelAnimationFrame(frame);
      renderer?.dispose();
    };
  }, []);

  return <div className="agent-horizon" aria-hidden="true">
    <div><canvas ref={canvas} /></div>
  </div>;
}
