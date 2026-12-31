import { tunnelShader } from "./flight";
export function prepareTunnel(blast) {
  const gl = blast.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    preserveDrawingBuffer: false,
  });
  if (!gl) return null;
  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  const vs =
    "#version 300 es\nout vec2 st; void main(){vec2 p=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);gl_Position=vec4(p,0,1);st=vec2(p.x,-p.y)*.5+.5;}";
  const program = gl.createProgram();
  for (const [k, source] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, tunnelShader],
  ]) {
    const shader = gl.createShader(k);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  return (force) => {
    if (!force && parallel && !gl.isContextLost() &&
        !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) return;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const logs = (gl.getAttachedShaders(program) ?? []).map(shader => gl.getShaderInfoLog(shader));
      const message = [gl.getProgramInfoLog(program), ...logs].filter(Boolean).join("\n");
      gl.deleteProgram(program);
      throw Error(message);
    }
    gl.useProgram(program);
    const size = gl.getUniformLocation(program, "size"),
      u = gl.getUniformLocation(program, "u");
    const maxWidth = 1152;
    return (t) => {
      const scale = Math.min(1.25, devicePixelRatio, maxWidth / innerWidth);
      const width = Math.round(innerWidth * scale),
        height = Math.round(innerHeight * scale);
      if (blast.width !== width || blast.height !== height) {
        blast.width = width;
        blast.height = height;
        gl.viewport(0, 0, width, height);
      }
      gl.uniform2f(size, width, height);
      gl.uniform1f(u, t);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  };
}
