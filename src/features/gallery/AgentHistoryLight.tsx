import * as React from "react";

/* Agency Interactive Awards Feature — Cathedral.
MIT License

Copyright (c) 2026 Cathedral / Michael Rowlinson

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

export interface AgencyPrismLightProps {
  /** Lime beam colour, in #rgb or #rrggbb form. */
  color?: string;
  /** Pale colour along the light rays. */
  lightColor?: string;
  /** CSS background; transparent allows the host section's colour through. */
  background?: string;
  /** 0–2. Default .75. */
  intensity?: number;
  /** 0–2. Default .3. Zero freezes the motion. */
  speed?: number;
  /** 0–1. Fine, animated grain. Default .2. */
  grain?: number;
  /** Horizontal/vertical focal point, measured from the top left. */
  origin?: { x: number; y: number };
  /** 0–1. Layer opacity. Default .7. */
  opacity?: number;
  /** Fade the top and bottom into the surrounding section. */
  fadeEdges?: boolean;
  quality?: "low" | "balanced" | "high";
  maxFPS?: number;
  /** Auto respects reduced motion; always is an explicit playback opt-in. */
  motion?: "auto" | "always" | "paused";
  /** Compatibility pause flag. Takes precedence over motion. */
  paused?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

const VERTEX = `
attribute vec2 aPosition;
void main() { gl_Position = vec4(aPosition, 0.0, 1.0); }
`;

// Original procedural-light implementation informed by the observed reference.
// No Framer runtime, copied Framer module, texture, video or 3D library is used.
const FRAGMENT = `
precision highp float;
uniform vec2 uSize;
uniform vec2 uOrigin;
uniform float uTime;
uniform float uIntensity;
uniform float uGrain;
uniform vec3 uLime;
uniform vec3 uLight;

float hash(float n) { return fract(sin(n*127.1+311.7)*43758.5453); }
float filmGrain(vec2 p) {
  return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);
}
mat2 turn(float angle) {
  return mat2(cos(angle),-sin(angle),sin(angle),cos(angle));
}
void main() {
  vec2 point = (gl_FragCoord.xy-uSize*vec2(uOrigin.x,1.0-uOrigin.y))/uSize.y;
  float radius = length(point);
  float total = 0.0;
  vec3 tinted = vec3(0.0);
  mat2 yaw = turn(.36*sin(uTime*.19));
  mat2 roll = turn(uTime*.115);

  // Project sixteen independently moving shafts from a tilted aperture.
  // Each shaft widens away from the origin and changes focus over time.
  for (int i=0; i<16; i++) {
    float id = float(i);
    float seed = hash(id+3.0);
    float theta = id*.3926991 + .18*sin(id*2.3+uTime*.24);
    vec3 axis = vec3(cos(theta),sin(theta),.6*sin(id*1.7+uTime*.14));
    axis.xz = yaw*axis.xz;
    axis.xy = roll*axis.xy;
    vec2 direction = normalize(axis.xy);
    float along = dot(point,direction);
    float across = abs(point.x*direction.y-point.y*direction.x);
    float focus = .66+.34*sin(uTime*.38+id*1.82);
    float spread = mix(.025,.14,seed)*(.65+.55*focus);
    float width = max(.001,abs(along)*spread);
    float profile = exp(-pow(across/width,2.25));
    float emergence = smoothstep(.025,.25+seed*.13,along);
    float reach = 1.0-smoothstep(.75+seed*.6,2.0+seed,along);
    float shoulder = .55+.45*sin(along*2.6+id*.8+uTime*.3);
    float energy = profile*emergence*reach*(.42+.58*focus)*shoulder;
    float pale = smoothstep(.18,.93,.5+.5*sin(id*1.3+along*2.2));
    vec3 tint = mix(uLime,uLight,pale);
    total += energy;
    tinted += tint*energy;
  }

  float noise = filmGrain(gl_FragCoord.xy+floor(uTime*30.0)*vec2(37.0,19.0));
  float alpha = (1.0-exp(-total*1.75*uIntensity))*smoothstep(.02,.16,radius);
  alpha *= mix(1.0,.35+noise*1.3,uGrain);
  gl_FragColor = vec4(tinted/max(total,.0001),clamp(alpha,0.0,.96));
}
`;
const clamp = (value: number, min: number, max: number) => Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : min;
function rgb(value: string, fallback: string): [number, number, number] {
  let hex = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(value) ? value.slice(1) : fallback.slice(1);
  if (hex.length === 3) hex = hex.split("").map(c => c + c).join("");
  return [0, 2, 4].map(start => parseInt(hex.slice(start, start + 2), 16) / 255) as [number, number, number];
}

/** Decorative, transparent light layer. Place inside a positioned section. */
export function AgencyPrismLight({
  color = "#b85648", lightColor = "#fff7ea", background = "transparent",
  intensity = .75, speed = .3, grain = .2, origin = { x: .72, y: .44 },
  opacity = .7, fadeEdges = true, quality = "balanced", maxFPS = 30,
  motion = "auto", paused = false, className = "", style,
}: AgencyPrismLightProps) {
  const host = React.useRef<HTMLDivElement>(null);
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const refresh = React.useRef<() => void>(() => {});
  const config = React.useRef({ color, lightColor, intensity, speed, grain, origin, maxFPS, motion, paused });

  React.useEffect(() => {
    config.current = { color, lightColor, intensity, speed, grain, origin, maxFPS, motion, paused };
    refresh.current();
  }, [color, lightColor, intensity, speed, grain, origin.x, origin.y, maxFPS, motion, paused]);

  React.useEffect(() => {
    const element = host.current, surface = canvas.current;
    if (!element || !surface) return;
    let disposed = false, frame = 0, lastFrame = 0, elapsed = 2.4, visible = true, drawnFrames = 0;
    let gl: WebGLRenderingContext | null = null;
    let program: WebGLProgram | null = null;
    let buffer: WebGLBuffer | null = null;
    let shaders: WebGLShader[] = [];
    let uniforms: Record<string, WebGLUniformLocation | null> = {};
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const mobile = window.matchMedia("(max-width: 759px), (pointer: coarse)");

    const stop = () => { cancelAnimationFrame(frame); frame = 0; lastFrame = 0; };
    const showFallback = () => { element.dataset.renderer = "fallback"; element.dataset.motion = "fallback"; surface.style.opacity = "0"; };
    const motionState = () => {
      const c = config.current;
      if (!visible || document.hidden) return "offscreen";
      if (c.paused || c.motion === "paused" || clamp(c.speed, 0, 2) === 0) return "paused";
      if (c.motion === "auto" && media.matches) return "reduced";
      return "running";
    };
    const release = () => {
      if (!gl) return;
      if (buffer) gl.deleteBuffer(buffer);
      if (program) gl.deleteProgram(program);
      shaders.forEach(shader => gl!.deleteShader(shader));
      buffer = null; program = null; shaders = [];
    };
    const draw = () => {
      if (!gl || !program || !surface.width || !surface.height || gl.isContextLost()) return;
      const c = config.current;
      gl.viewport(0, 0, surface.width, surface.height);
      gl.uniform2f(uniforms.uSize, surface.width, surface.height);
      gl.uniform2f(uniforms.uOrigin, clamp(c.origin.x, -.5, 1.5), clamp(c.origin.y, -.5, 1.5));
      gl.uniform1f(uniforms.uTime, elapsed);
      gl.uniform1f(uniforms.uIntensity, clamp(c.intensity, 0, 2));
      gl.uniform1f(uniforms.uGrain, clamp(c.grain, 0, 1));
      gl.uniform3fv(uniforms.uLime, rgb(c.color, "#b85648"));
      gl.uniform3fv(uniforms.uLight, rgb(c.lightColor, "#fff7ea"));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      // Read-only diagnostics also make reduced-motion/mobile playback verifiable.
      element.dataset.frame = String(++drawnFrames);
      element.dataset.time = elapsed.toFixed(3);
    };
    const tick = (now: number) => {
      frame = 0;
      if (disposed || !visible || document.hidden || !program || gl?.isContextLost()) return;
      const c = config.current;
      const state = motionState();
      element.dataset.motion = state;
      const animate = state === "running";
      if (!lastFrame || now - lastFrame >= 1000 / clamp(c.maxFPS, 10, 60)) {
        if (lastFrame && animate) elapsed += Math.min((now-lastFrame)/1000, .12) * clamp(c.speed, 0, 2);
        lastFrame = now;
        draw();
      }
      if (animate) frame = requestAnimationFrame(tick);
    };
    const schedule = () => {
      stop();
      if (disposed) return;
      if (!program || gl?.isContextLost()) { element.dataset.motion = "fallback"; return; }
      element.dataset.motion = motionState();
      if (visible && !document.hidden) frame = requestAnimationFrame(tick);
    };
    const resize = () => {
      const { width, height } = element.getBoundingClientRect();
      if (width <= 0 || height <= 0) return;
      // Keep the same shader on phones, with a smaller backing buffer instead
      // of disabling animation because a device has a high pixel ratio.
      const settings = quality === "low" ? { dpr: 1, pixels: 700000 }
        : quality === "high" ? { dpr: 2, pixels: 2000000 }
          : mobile.matches ? { dpr: 1.25, pixels: 700000 } : { dpr: 1.5, pixels: 1200000 };
      const ratio = Math.min(window.devicePixelRatio || 1, settings.dpr, Math.sqrt(settings.pixels / (width * height)));
      const nextWidth = Math.max(1, Math.round(width * ratio));
      const nextHeight = Math.max(1, Math.round(height * ratio));
      if (surface.width !== nextWidth) surface.width = nextWidth;
      if (surface.height !== nextHeight) surface.height = nextHeight;
      schedule();
    };
    const initialize = () => {
      try {
        gl = surface.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: false, depth: false, stencil: false, powerPreference: "low-power" });
        if (!gl) { showFallback(); return; }
        const compile = (type: number, source: string) => {
          const shader = gl!.createShader(type);
          if (!shader) throw new Error("Shader allocation failed");
          shaders.push(shader); gl!.shaderSource(shader, source); gl!.compileShader(shader);
          if (!gl!.getShaderParameter(shader, gl!.COMPILE_STATUS)) throw new Error("Shader compilation failed");
          return shader;
        };
        program = gl.createProgram();
        if (!program) throw new Error("Program allocation failed");
        gl.attachShader(program, compile(gl.VERTEX_SHADER, VERTEX));
        const highPrecision = (gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT)?.precision ?? 0) > 0;
        // WebGL 1 does not require fragment highp. Keep the accepted shader on
        // capable devices and bound the grain input on older mobile GPUs.
        const fragment = highPrecision ? FRAGMENT : FRAGMENT
          .replace("precision highp float;", "precision mediump float;")
          .replace("dot(p,vec2(12.9898,78.233))", "dot(mod(p,128.0),vec2(12.9898,78.233))");
        gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error("Shader linking failed");
        gl.useProgram(program);
        buffer = gl.createBuffer();
        if (!buffer) throw new Error("Buffer allocation failed");
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
        const location = gl.getAttribLocation(program, "aPosition");
        gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
        uniforms = Object.fromEntries(["uSize", "uOrigin", "uTime", "uIntensity", "uGrain", "uLime", "uLight"].map(name => [name, gl!.getUniformLocation(program!, name)]));
        element.dataset.renderer = "webgl"; surface.style.opacity = "1";
        resize();
      } catch { release(); showFallback(); }
    };
    const lost = (event: Event) => { event.preventDefault(); stop(); showFallback(); };
    const restored = () => { release(); initialize(); };
    surface.addEventListener("webglcontextlost", lost);
    surface.addEventListener("webglcontextrestored", restored);
    media.addEventListener("change", schedule);
    mobile.addEventListener("change", resize);
    document.addEventListener("visibilitychange", schedule);
    window.addEventListener("resize", resize);
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    const intersection = new IntersectionObserver(entries => { visible = entries[0]?.isIntersecting ?? true; schedule(); }, { rootMargin: "100px" });
    intersection.observe(element);
    refresh.current = schedule;
    initialize();
    return () => {
      disposed = true; stop(); refresh.current = () => {};
      observer.disconnect(); intersection.disconnect();
      media.removeEventListener("change", schedule);
      mobile.removeEventListener("change", resize);
      document.removeEventListener("visibilitychange", schedule);
      window.removeEventListener("resize", resize);
      surface.removeEventListener("webglcontextlost", lost);
      surface.removeEventListener("webglcontextrestored", restored);
      release();
    };
  }, [quality]);

  const fade = fadeEdges ? "linear-gradient(to bottom, transparent, #000 16%, #000 80%, transparent)" : undefined;
  return <div ref={host} className={`agency-prism-light ${className}`} aria-hidden="true" data-renderer="fallback" data-motion="fallback"
    style={{ position: "absolute", inset: 0, overflow: "hidden", pointerEvents: "none", background, ...style }}>
    <div style={{ position: "absolute", inset: 0, opacity: clamp(opacity, 0, 1), maskImage: fade, WebkitMaskImage: fade }}>
      <div className="agency-prism-fallback" style={{
        left: clamp(origin.x, -.5, 1.5) * 100 + "%",
        top: clamp(origin.y, -.5, 1.5) * 100 + "%",
        color, opacity: clamp(intensity, 0, 1),
        background: `repeating-conic-gradient(from 21deg, transparent 0deg, ${lightColor} 9deg, transparent 18deg 23deg, currentColor 35deg, transparent 49deg 56deg, currentColor 61deg, transparent 68deg 72deg)`,
        animationDuration: 54 / clamp(speed, .01, 2) + "s",
        animationPlayState: paused || motion === "paused" || speed <= 0 ? "paused" : "running",
      }} />
      <canvas ref={canvas} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", display: "block" }} />
    </div>
    <style>{`.agency-prism-light[data-renderer="webgl"] > div > .agency-prism-fallback { display: none; }`}</style>
  </div>;
}
