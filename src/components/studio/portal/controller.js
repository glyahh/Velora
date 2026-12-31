import { prepareScene } from "./sea";
import { starField } from "./stars";
import { arrival } from "./arrival";
import { prepareTunnel } from "./tunnel";
import { ocean } from "./artwork";

const clamp = (v) => Math.min(1, Math.max(0, v));
const smooth = (v) => clamp(v) ** 2 * (3 - 2 * clamp(v));
// Keep the shortest reveal visible even if rendering a tunnel frame stalls.
const maxPassageFrame = 120;
const release = (canvas) =>
  canvas
    .getContext("webgl2")
    ?.getExtension("WEBGL_lose_context")
    ?.loseContext();

// W1 — Liquid Effect Animation (minhxthanh, 21st 9172), threejs-components 0.0.22.
function waterResources() {
  const image = new Image();
  image.src = ocean;
  return Promise.all([import("./liquid"), image.decode()]).then(([module]) => ({
    LiquidBackground: module.default, image,
  }));
}

// Let decoding and module loading overlap the initial React and glyph setup.
// A direct route or reduced-motion launch has no use for the liquid renderer.
let waterAssets;
export function preloadWater() {
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    waterAssets ??= waterResources().catch(() => undefined);
  }
}

async function water(form, signal, visible) {
  const resources = await waterAssets ?? await waterResources();
  waterAssets = undefined;
  const { LiquidBackground, image } = resources;
  if (!visible()) return;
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
  // Swell: sample the path on the simulation clock, not once per mouse event.
  const step = 10;
  let previous, pointer, lastStroke, lastFrame;
  function lift() {
    previous = pointer = undefined;
  }
  function reset() {
    lift();
    lastStroke = lastFrame = undefined;
    mesh.attenuation = 0;
    mesh.update();
    app.three.renderer.render(app.three.scene, app.three.camera);
  }
  form.addEventListener("pointermove", event => {
    if (!visible() || !event.isPrimary || event.target.closest("button")) return lift();
    if (!event.movementX && !event.movementY) return;
    const r = form.getBoundingClientRect();
    if (!r.width) return;
    const x = (event.clientX - r.left) / r.width;
    const y = (r.top + r.height / 2 - event.clientY) / r.width;
    if (pointer && pointer.x === x && pointer.y === y) return;
    // A single movement across the edge starts a short wake at the entry point.
    if (!pointer) {
      const dx = event.movementX / r.width, dy = event.movementY / r.width;
      const scale = Math.min(1, 0.0056 / Math.hypot(dx, dy));
      previous = { x: x - dx * scale, y: y + dy * scale };
    }
    pointer = { x, y };
    lastStroke = performance.now();
  }, { signal });
  form.addEventListener("pointerleave", lift, { signal });
  form.addEventListener("pointercancel", lift, { signal });
  let ratio = 0;
  function fitWater() {
    if (!visible()) return;
    const width = form.clientWidth;
    if (!width || (width === size.width && ratio === devicePixelRatio)) return;
    size.width = width;
    size.height = Math.round(width * 0.41);
    ratio = devicePixelRatio;
    app.three.resize();
    // Three writes integer CSS pixels. Let the form supply its fractional width.
    canvas.style.width = "100%";
    canvas.style.height = "auto";
    reset();
  }
  const observer = new ResizeObserver(fitWater);
  observer.observe(form);
  signal.addEventListener("abort", () => observer.disconnect());
  window.addEventListener("resize", fitWater, { signal });
  fitWater();
  return {
    resume() {
      fitWater();
      if (lastStroke !== undefined) reset();
      else lift();
    },
    tick(now) {
      if (ratio !== devicePixelRatio) fitWater();
      if (lastStroke === undefined) return;
      const age = now - lastStroke;
      if (age >= 2600) return reset();
      const elapsed = lastFrame === undefined ? step : Math.min(4 * step, now - lastFrame);
      const steps = Math.floor(elapsed / step);
      if (steps < 1) return;
      const fade = clamp((age - 900) / 1700);
      mesh.attenuation = 0.994 * (1 - fade ** 4);
      const moving = pointer !== previous;
      const dx = moving ? (pointer.x - previous.x) / steps : 0;
      const dy = moving ? (pointer.y - previous.y) / steps : 0;
      const speed = moving ? Math.min(1, Math.hypot(dx, dy) / 0.0056) : 0;
      for (let i = 1; i <= steps; i++) {
        if (moving) {
          const x = previous.x + dx * i, y = previous.y + dy * i;
          const strength = speed * (0.8 + 0.35 * Math.cos(35 + x * 130)) * 0.0018;
          // A broad trough and a narrow crest refract the existing reflection.
          mesh.addDrop(2 * x - 1, 2 * y / 0.41, 0.032, -0.42 * strength);
          mesh.addDrop(2 * x - 1, 2 * y / 0.41, 0.018, 1.42 * strength);
        }
        mesh.update();
      }
      previous = pointer;
      lastFrame = now - elapsed % step;
      app.three.renderer.render(app.three.scene, app.three.camera);
    },
  };
}

export function mount(home, present) {
  const controller = new AbortController(),
    { signal } = controller;
  const film = home.querySelector(".portal-film"),
    picture = film.querySelector("img"),
    form = home.querySelector("form");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0,
    render,
    liquid,
    stars,
    finish,
    origin = performance.now();
  const layer = document.createElement("canvas");
  const surface = document.createElement("div");
  surface.className = "portal-live";
  surface.ariaHidden = "true";
  surface.hidden = true;
  const nativeStartup = Boolean(present);
  let sceneReady = false, sceneFailed = false, decoded = false;
  let blendElapsed = nativeStartup ? 460 : 0, blendPrevious = null;
  let waterTask;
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
    if (!sceneReady) return;
    const t = Math.max(0, (now - origin) / 1000);
    // A stalled frame must not skip the handoff and turn it into a cut.
    if (blendElapsed < 460) {
      if (blendPrevious !== null)
        blendElapsed += Math.min(36, Math.max(0, now - blendPrevious));
      blendPrevious = now;
    }
    const mix = smooth(blendElapsed / 460);
    render(t, t, Number(form.contains(document.activeElement)), mix);
    stars.setFade(mix);
    stars.draw(t);
  }
  function repeat(now) {
    if (!skyVisible()) return;
    // Allow the entire 2.6 s liquid decay to finish before throttling.
    const interval = 16 + 48 * smooth((now - activeAt - 3000) / 7000);
    if (now - previous >= interval) {
      if (previous && now - previous > 160 && ceiling > 440) {
        ceiling = Math.max(440, Math.floor(ceiling * 0.7));
        resize();
      }
      previous = now;
      paint(now);
      liquid?.tick(now);
    }
    frame = requestAnimationFrame(repeat);
  }
  function resize() {
    if (!stars || sceneFailed) return false;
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
  function fitScene() {
    if (!resize()) return;
    if (sceneReady) paint(performance.now());
    else if (render) primeSky();
  }
  function sync() {
    previous = 0;
    blendPrevious = null;
    wake();
    cancelAnimationFrame(frame);
    surface.hidden = !sceneReady || reduce.matches;
    if (nativeStartup) picture.style.visibility = surface.hidden ? "" : "hidden";
    if (!skyVisible()) {
      if (!present) pauseSkyCheck();
      return;
    }
    if (!render && !sceneFailed) {
      if (decoded || !finishScene) void init();
      return;
    }
    fitScene();
    if (render) loadWater();
    liquid?.resume();
    if (sceneReady) frame = requestAnimationFrame(repeat);
    else watchSky();
  }
  let finishScene, firstFrame;
  let scenePoll = 0, sceneRetry = 0;
  let frameCheck = 0, frameRetry = 0, submittedAt = 0;
  let sceneAllocated = false, skyGeneration = 0;

  function sceneVisible() {
    return !signal.aborted && !reduce.matches &&
      (present || (!document.hidden && !home.dataset.inactive));
  }
  function skyVisible() {
    return !finish && sceneVisible();
  }
  function finishStartup(phase) {
    if (!present || signal.aborted) return;
    const show = present;
    present = undefined;
    performance.mark("velora:portal:" + phase);
    show(phase);
  }
  function fallback() {
    if (!decoded) return;
    if (reduce.matches) finishStartup("reducedMotion");
    else if (sceneFailed) finishStartup("gpuUnavailable");
  }
  function pauseSkyCheck() {
    cancelAnimationFrame(frameCheck);
    clearTimeout(frameRetry);
    frameCheck = frameRetry = 0;
  }
  function dropSky() {
    cancelAnimationFrame(scenePoll);
    clearTimeout(sceneRetry);
    pauseSkyCheck();
    firstFrame?.dispose();
    firstFrame = undefined;
    finishScene = undefined;
    sceneFailed = true;
    sceneReady = false;
    sync();
    fallback();
  }
  layer.addEventListener("webglcontextlost", dropSky, { signal });

  function watchSky() {
    if (!firstFrame || frameCheck || frameRetry || !skyVisible()) return;
    if (present) {
      // Hidden WebViews do not guarantee animation-frame callbacks.
      frameRetry = setTimeout(() => {
        frameRetry = 0;
        checkFirstFrame(performance.now());
      }, performance.now() - submittedAt < 650 ? 8 : 48);
    } else if (performance.now() - submittedAt < 650) {
      frameCheck = requestAnimationFrame(checkFirstFrame);
    } else {
      // A slow GPU or a trip into the gallery is not a lost context.
      // Keep the photo and poll less often until the same frame is ready.
      frameRetry = setTimeout(() => {
        frameRetry = 0;
        if (firstFrame && skyVisible()) frameCheck = requestAnimationFrame(checkFirstFrame);
      }, 96);
    }
  }
  function checkFirstFrame(now) {
    frameCheck = 0;
    if (!firstFrame || !skyVisible()) return;
    const status = firstFrame.poll();
    if (status === "pending") {
      watchSky();
      return;
    }
    if (status === "failed") {
      dropSky();
      return;
    }
    firstFrame.dispose();
    firstFrame = undefined;
    const generation = skyGeneration;
    const ready = (at) => {
      if (signal.aborted || sceneFailed || generation !== skyGeneration) return;
      sceneReady = true;
      origin = at;
      if (!nativeStartup) paint(at);
      sync();
      if (reduce.matches) fallback();
      else finishStartup("animated");
    };
    if (present && waterTask) {
      // W1 builds an environment map on the same GPU. Do not let that first
      // heavy draw suspend the welcome animation immediately after reveal.
      void waterTask.then(() => ready(performance.now()));
    } else ready(now);
  }
  function primeSky() {
    pauseSkyCheck();
    firstFrame?.dispose();
    skyGeneration++;
    const mix = Number(nativeStartup);
    render(0, 0, 0, mix);
    stars.setFade(mix);
    stars.draw(0);
    firstFrame = render.firstFrame();
    if (!firstFrame) {
      dropSky();
      return;
    }
    submittedAt = performance.now();
    if (present) performance.mark("velora:portal:submitted");
    watchSky();
  }

  function loadWater() {
    waterTask ??= water(form, signal, sceneVisible)
      .then(layer => {
        liquid = layer;
        if (!layer) waterTask = undefined;
      })
      .catch(console.warn);
  }
  function activateScene() {
    if (!sceneVisible() || render || !finishScene || sceneFailed) return;
    try {
      const ready = finishScene(picture);
      if (!ready) {
        if (present) sceneRetry = setTimeout(activateScene, 8);
        else scenePoll = requestAnimationFrame(activateScene);
        return;
      }
      render = ready;
      finishScene = undefined;
      film.append(surface);
      surface.append(layer);
      stars = starField(home, film, layer, picture, signal, surface);
      resize();
      primeSky();
      loadWater();
    } catch (error) {
      dropSky();
      console.warn(error);
    }
  }
  const image = picture.decode().then(() => { decoded = true; });
  const init = async () => {
    try {
      if (present) performance.mark("velora:portal:loading");
      if (sceneVisible() && !render && !sceneFailed) {
        finishScene ??= prepareScene(layer, 10);
        sceneAllocated = Boolean(finishScene);
        if (!finishScene) dropSky();
        else if (present) loadWater();
      }
      await image;
      if (signal.aborted) return;
      if (present) performance.mark("velora:portal:decoded");
      fallback();
      activateScene();
    } catch (error) {
      console.warn(error);
      // A failed decode cannot produce either legitimate startup scene.
      if (!decoded) {
        try { await image; } catch {
          finishStartup("failed");
          return;
        }
      }
      dropSky();
    }
  };
  present?.("loading");
  void init();
  window.addEventListener("resize", () => {
    if (!sceneVisible()) return;
    wake();
    fitScene();
  }, { signal });
  document.addEventListener("visibilitychange", sync, { signal });
  reduce.addEventListener(
    "change",
    () => {
      fallback();
      sync();
    },
    { signal },
  );
  // The renderer lives with the visited home scene. While in the gallery the
  // scene is parked, with no RAF, and keeps its last rendered frame for return.
  const canvas = document.createElement("canvas");
  canvas.className = "portal-flight";
  canvas.ariaHidden = "true";
  let tunnel, finishTunnel;
  let pending = 0;
  function prepare(force = false) {
    if (tunnel !== undefined || signal.aborted || reduce.matches || document.hidden) return;
    cancelAnimationFrame(pending);
    try {
      finishTunnel ??= prepareTunnel(canvas);
      if (!finishTunnel) {
        tunnel = null;
        return;
      }
      const ready = finishTunnel(force);
      if (!ready) {
        // Don't wait for the tunnel link during the window reveal.
        pending = requestAnimationFrame(() => prepare());
        return;
      }
      finishTunnel = undefined;
      tunnel = ready;
      tunnel(0.4);
    } catch (error) {
      tunnel = null;
      console.warn(error);
    }
  }
  let warmup = 0;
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
    function align(nextStart) {
      camera.startTime = input.startTime = nextStart;
    }
    align(start);
    return {
      align,
      cancel() {
        camera.cancel();
        input.cancel();
      },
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
      }
      sync();
      return;
    }
    if (reduce.matches || document.hidden) {
      done();
      return;
    }
    prepare(true);
    if (!tunnel) {
      done();
      return;
    }
    cancelAnimationFrame(frame);
    const forward = direction === "in";
    const workspace = document.querySelector(".studio-workspace");
    let lookForArt = forward && !workspace?.dataset.searching;
    let wall, homeMotion;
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
      homeMotion?.cancel();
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
    pauseSkyCheck();
    window.addEventListener("resize", retarget);
    reduce.addEventListener("change", interrupt);
    document.addEventListener("visibilitychange", interrupt);
    document.body.append(canvas);
    let start, lastFrame;
    function draw(now) {
      try {
        if (start === undefined) {
          start = now;
          homeMotion = moveHome(forward, start);
        } else {
          const overrun = now - lastFrame - maxPassageFrame;
          if (overrun > 0) {
            start += overrun;
            homeMotion.align(start);
          }
        }
        lastFrame = now;
        const ms = now - start;
        const s = forward ? ms / 1840 : 1 - ms / duration;
        // Look up the prepared card once, when the tunnel fully covers it.
        if (lookForArt && s >= 0.43) {
          lookForArt = false;
          const art = workspace?.querySelector(".default-cover img");
          if (art?.naturalWidth) wall = arrival(art, smooth);
          if (wall) duration = 3340;
        }
        if (ms >= duration) {
          complete();
          return;
        }
        const t = clamp(s);
        // Warm the live scene under the opaque tunnel and keep advancing its
        // original clock until the regular animation loop takes over.
        home.style.visibility = t < 0.45 ? "" : "hidden";
        if (!forward && render && t <= 0.52) paint(now);
        const remaining = duration - ms;
        controls?.style.setProperty("--passage-controls", smooth((390 - remaining) / 310));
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
      fitScene();
      liquid?.resume();
    }
    raf = requestAnimationFrame(draw);
  }
  return {
    warm() {
      // Begin linking on the first visible frame. Waiting for idle can leave
      // the entire compile on the Enter key path during continuous animation.
      cancelAnimationFrame(warmup);
      warmup = requestAnimationFrame(() => prepare());
    },
    transition,
    dispose() {
      controller.abort();
      finish?.(true);
      cancelAnimationFrame(warmup);
      cancelAnimationFrame(pending);
      cancelAnimationFrame(scenePoll);
      clearTimeout(sceneRetry);
      cancelAnimationFrame(frame);
      picture.style.visibility = "";
      pauseSkyCheck();
      if (tunnel || finishTunnel) release(canvas);
      firstFrame?.dispose();
      if (sceneAllocated) release(layer);
      surface.remove();
    },
  };
}
