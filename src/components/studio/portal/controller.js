import { createScene } from "./sea";
import { starField } from "./stars";
import { arrival } from "./arrival";
import { makeTunnel } from "./tunnel";
import { ocean } from "./artwork";

const clamp = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => clamp(v) ** 2 * (3 - 2 * clamp(v));
const release = (canvas) =>
  canvas
    .getContext("webgl2")
    ?.getExtension("WEBGL_lose_context")
    ?.loseContext();

// W1 — Liquid Effect Animation (minhxthanh, 21st 9172), threejs-components 0.0.22.
async function water(form, signal, reduce) {
  const image = new Image();
  image.src = ocean;
  const [{ default: LiquidBackground }] = await Promise.all([
    import("./liquid"),
    image.decode(),
  ]);
  if (signal.aborted) return;
  const tex = document.createElement("canvas");
  tex.width = 1440;
  tex.height = 590;
  // Keep the reference framing (75% across, just below the horizon),
  // including when a local replacement has a different resolution.
  const centerY = image.naturalHeight * (692 / 1152);
  const width = Math.min(image.naturalWidth * 0.75, 2 * (image.naturalHeight - centerY) * tex.width / tex.height);
  const height = width * tex.height / tex.width;
  tex.getContext("2d").drawImage(image,
    (image.naturalWidth - width) / 2, centerY - height / 2,
    width, height, 0, 0, tex.width, tex.height);
  const canvas = document.createElement("canvas");
  canvas.className = "portal-liquid";
  canvas.ariaHidden = "true";
  form.prepend(canvas);
  const size = { width: form.clientWidth, height: Math.round(form.clientWidth * 0.41) };
  const app = LiquidBackground(canvas, { autoRender: false, size });
  const mesh = app.liquidPlane;
  mesh.material.metalness = 0.75;
  mesh.material.roughness = 0.25;
  mesh.uniforms.displacementScale.value = 5;
  signal.addEventListener("abort", () => {
    app.dispose();
    canvas.remove();
    release(canvas);
  });
  await app.loadImage(tex);
  if (signal.aborted) return;
  let lastStroke = null;
  form.addEventListener(
    "pointermove",
    (event) => {
      if (reduce.matches || (!event.movementX && !event.movementY)) return;
      lastStroke = performance.now();
      const r = form.getBoundingClientRect();
      mesh.addDrop(
        ((event.clientX - r.x) / r.width) * 2 - 1,
        (r.height - 2 * (event.clientY - r.y)) / (r.width * 0.41),
        0.025,
        0.0025,
      );
    },
    { signal },
  );
  // Damp both height and velocity. The final zero step restores a flat surface
  // even if the last frame was skipped. Keep the still frame until a new stroke.
  function draw(attenuation) {
    mesh.attenuation = attenuation;
    mesh.update();
    app.three.renderer.render(app.three.scene, app.three.camera);
  }
  let ratio = 0;
  function fitWater() {
    const width = form.clientWidth;
    if (!width || (width === size.width && ratio === devicePixelRatio)) return;
    size.width = width;
    size.height = Math.round(width * 0.41);
    ratio = devicePixelRatio;
    app.three.resize();
    // Three writes integer CSS pixels. Let the form supply its fractional width.
    canvas.style.width = "100%";
    canvas.style.height = "auto";
    lastStroke = null;
    draw(0);
  }
  const observer = new ResizeObserver(fitWater);
  observer.observe(form);
  signal.addEventListener("abort", () => observer.disconnect());
  window.addEventListener("resize", fitWater, { signal });
  fitWater();
  return (now) => {
    if (ratio !== devicePixelRatio) fitWater();
    if (lastStroke === null) return;
    const age = now - lastStroke;
    const fade = clamp((age - 900) / 1700);
    draw(0.995 * (1 - fade ** 4));
    if (fade === 1) lastStroke = null;
  };
}

export function mount(home) {
  const controller = new AbortController(),
    { signal } = controller;
  const film = home.querySelector(".portal-film"),
    picture = film.querySelector("img"),
    form = home.querySelector("form");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0,
    render,
    drawWater,
    stars,
    finish,
    origin = performance.now();
  const layer = document.createElement("canvas");
  let ceiling = 1080;
  let previous = 0;
  let activeAt = origin;
  function wake() {
    activeAt = performance.now();
  }
  for (const event of ["pointermove", "pointerdown", "keydown", "input", "focusin"]) {
    home.addEventListener(event, wake, { signal });
  }
  layer.className = "portal-sky";
  function paint(now) {
    const t = (now - origin) / 1000;
    render(t, [t, Number(form.contains(document.activeElement)), 0, 0]);
    stars.draw(t);
  }
  function repeat(now) {
    if (document.hidden || reduce.matches || signal.aborted) return;
    // Allow the entire 2.6 s liquid decay to finish before throttling.
    const interval = 16 + 48 * smooth((now - activeAt - 3000) / 7000);
    if (now - previous >= interval) {
      if (previous && now - previous > 160 && ceiling > 440) {
        ceiling = Math.max(440, Math.floor(ceiling * 0.7));
        resize();
      }
      previous = now;
      paint(now);
      drawWater?.(now);
    }
    frame = requestAnimationFrame(repeat);
  }
  function resize() {
    if (!stars || home.dataset.inactive) return false;
    const unit = Math.min(
      ceiling,
      Math.round(picture.clientWidth * Math.min(1.5, devicePixelRatio)),
    );
    if (layer.width === unit && layer.height === Math.round((unit * 16) / 9)) return;
    layer.width = Math.max(1, unit);
    layer.height = Math.max(1, Math.round((unit * 16) / 9));
    stars.fitStars();
    return true;
  }
  function sync() {
    previous = 0;
    wake();
    cancelAnimationFrame(frame);
    if (!render) return;
    layer.hidden = reduce.matches;
    if (!reduce.matches && !document.hidden && !home.dataset.inactive && !finish)
      frame = requestAnimationFrame(repeat);
  }
  const init = () =>
    picture
      .decode()
      .then(() => {
        if (signal.aborted || reduce.matches || render) return;
        render = createScene(layer, picture, 10);
        if (!render) return;
        film.append(layer);
        stars = starField(home, film, layer, picture, signal);
        origin = performance.now() - (finish ? 3400 : 0);
        resize();
        if (finish || home.dataset.inactive) paint(origin + 3400);
        sync();
        water(form, signal, reduce)
          .then((draw) => {
            drawWater = draw;
          })
          .catch(console.warn);
      })
      .catch(console.warn);
  init();
  window.addEventListener("resize", () => {
    wake();
    if (resize() && finish && !reduce.matches) paint(performance.now());
  }, { signal });
  document.addEventListener("visibilitychange", sync, { signal });
  reduce.addEventListener(
    "change",
    () => {
      if (!reduce.matches && !render) init();
      else sync();
    },
    { signal },
  );
  // The renderer lives with the visited home scene. While in the gallery the
  // scene is parked, with no RAF, and keeps its last rendered frame for return.
  const canvas = document.createElement("canvas");
  canvas.className = "portal-flight";
  canvas.ariaHidden = "true";
  let tunnel;
  function prepare() {
    if (tunnel !== undefined || signal.aborted || reduce.matches || document.hidden) return;
    try {
      tunnel = makeTunnel(canvas);
      tunnel?.(0.4);
    } catch (error) {
      tunnel = null;
      console.warn(error);
    }
  }
  const warmup = requestAnimationFrame(prepare);
  // Keep camera and input movement on the compositor while React mounts
  // the gallery. Both directions use the same path as the tunnel shader.
  function moveHome(forward, start) {
    const path = Array.from({ length: 41 }, (_, i) => (i / 40) * 0.45);
    const options = {
      duration: (forward ? 1840 : 1520) * 0.45,
      delay: forward ? 0 : 1520 * 0.55,
      direction: forward ? "normal" : "reverse",
      fill: "both",
    };
    const camera = film.animate(path.map(t => ({
      transform: `translateY(${11.5 * smooth((t - 0.12) / 0.574)}vh) scale(${1 / (1 - 0.897 * smooth(t / 0.49))})`,
    })), options);
    const input = form.animate(path.map(t => ({
      opacity: 1 - smooth(t / 0.182),
      transform: `translateY(${-28 * smooth(t / 0.235)}vh)`,
    })), options);
    camera.startTime = input.startTime = start;
    return () => {
      camera.cancel();
      input.cancel();
    };
  }
  const controls = home.parentElement.querySelector(".studio-titlebar");
  function transition(direction, done) {
    finish?.(true);
    if (!direction) {
      // Clear only after React has committed the resting route. Removing the
      // cover in the previous RAF can expose home for one frame over the grid.
      home.style.visibility = "";
      controls?.style.removeProperty("--passage-controls");
      if (home.dataset.inactive) {
        form.reset();
        stars?.reset();
        drawWater?.(Infinity);
      }
      sync();
      return;
    }
    if (reduce.matches || document.hidden) {
      done();
      return;
    }
    prepare();
    if (!tunnel) {
      done();
      return;
    }
    cancelAnimationFrame(frame);
    const forward = direction === "in";
    const workspace = document.querySelector(".studio-workspace");
    let art = forward && !workspace?.dataset.searching && workspace?.querySelector(".default-cover img");
    let wall, stopHome;
    let duration = forward ? 1840 : 1520;
    let raf = 0;
    const complete = (cancelled = false) => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", retarget);
      reduce.removeEventListener("change", interrupt);
      document.removeEventListener("visibilitychange", interrupt);
      canvas.remove();
      wall?.dispose();
      home.style.visibility = forward ? "hidden" : "";
      controls?.style.setProperty("--passage-controls", "1");
      stopHome?.();
      if (workspace) {
        workspace.style.opacity = "";
        workspace.style.transform = "";
      }
      finish = null;
      if (!signal.aborted && !cancelled) done();
    };
    const retarget = () => wall?.resize();
    const interrupt = () => complete();
    finish = complete;
    window.addEventListener("resize", retarget);
    reduce.addEventListener("change", interrupt);
    document.addEventListener("visibilitychange", interrupt);
    document.body.append(canvas);
    let start;
    function draw(now) {
      try {
        if (start === undefined) {
          start = now;
          stopHome = moveHome(forward, start);
        }
        const ms = now - start;
        const s = forward ? ms / 1840 : 1 - ms / duration;
        // Decide once, under full cover. Never extend the timeline for an
        // missing or unavailable example.
        if (art && s >= 0.43) {
          if (art.naturalWidth) wall = arrival(art, smooth);
          art = null;
          if (wall) duration = 3340;
        }
        if (ms >= duration) {
          complete();
          return;
        }
        const t = clamp(s);
        // Warm the live scene under the opaque tunnel and keep advancing its
        // original clock until the regular animation loop takes over.
        if (!forward && render && t <= 0.52) paint(now);
        const remaining = duration - ms;
        controls?.style.setProperty("--passage-controls", smooth((390 - remaining) / 310));
        home.style.visibility = t < 0.45 ? "" : "hidden";
        if (t >= 0.45 && workspace && !wall) {
          const k = smooth((t - 0.475) / 0.506);
          workspace.style.transform = `scale(${1 - 0.19 * (1 - k) ** 2})`;
          workspace.style.opacity = 0.12 + 0.88 * smooth(k / 0.95);
        }
        wall?.land(s);
        if (t < 1 || !forward) tunnel(t);
        else if (canvas.isConnected) canvas.remove();
        raf = requestAnimationFrame(draw);
      } catch (error) {
        console.warn(error);
        complete();
      }
    }
    if (!forward) {
      home.style.visibility = "hidden";
      resize();
    }
    raf = requestAnimationFrame(draw);
  }
  return {
    transition,
    dispose() {
      controller.abort();
      finish?.(true);
      cancelAnimationFrame(warmup);
      cancelAnimationFrame(frame);
      if (tunnel) release(canvas);
      if (render) release(layer);
      layer.remove();
    },
  };
}
