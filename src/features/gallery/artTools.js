// Standalone script embedded only in artwork that calls it. No access to the host.
window.VArt = (() => {
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

  const surfaces = new WeakMap();
  // Build the height field once, then shade its normals with a diffuse and a half-vector lobe.
  function surface(w, h, height) {
    const normals = new Float32Array(w * h * 3);
    const field = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) field[y * w + x] = Math.min(1, height((x + .5) / w, (y + .5) / h));
    }
    const depth = .055 * Math.min(w, h);
    for (let i = 0; i < field.length; i++) {
      if (!(field[i] >= 0)) continue;
      const dx = depth * (Math.max(0, field[i % w ? i - 1 : i]) - Math.max(0, field[(i + 1) % w ? i + 1 : i]));
      const dy = depth * (Math.max(0, field[i >= w ? i - w : i]) - Math.max(0, field[i + w < field.length ? i + w : i]));
      const nz = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      normals[i * 3] = dx * nz;
      normals[i * 3 + 1] = dy * nz;
      normals[i * 3 + 2] = nz;
    }
    return { w, h, height, normals, pixels: new ImageData(w, h) };
  }

  function relief(canvas, height, color = "#b0b0b0", angle = -0.8, gloss = 0.35) {
    const w = canvas.width, h = canvas.height;
    if (!w || !h) return;
    let cached = surfaces.get(canvas);
    if (!cached || cached.height !== height || cached.w !== w || cached.h !== h) {
      cached = surface(w, h, height);
      surfaces.set(canvas, cached);
    }
    const { normals, pixels } = cached;
    const data = pixels.data;
    const rgb = parseInt(color.slice(1), 16);
    const lx = .8 * Math.cos(angle), ly = .8 * Math.sin(angle);
    // Tabulate the specular lobe instead of exponentiating each pixel on every frame.
    gloss = clamp(gloss, 0, 1);
    const highlights = new Float32Array(4097);
    for (let i = 0; i <= 4096; i++) highlights[i] = 220 * gloss * Math.pow(i / 4096, 12 + gloss * 70);
    for (let j = 0, k = 0; j < normals.length; j += 3, k += 4) {
      const z = normals[j + 2];
      if (!z) continue;
      const side = normals[j] * lx + normals[j + 1] * ly;
      const diffuse = .26 + .91 * Math.max(0, side + .6 * z);
      const shine = highlights[Math.round(Math.max(0, side + 1.6 * z) * (4096 / Math.sqrt(3.2)))];
      data[k] = (rgb >> 16) * diffuse + shine;
      data[k + 1] = (rgb >> 8 & 255) * diffuse + shine;
      data[k + 2] = (rgb & 255) * diffuse + shine;
      data[k + 3] = 255;
    }
    canvas.getContext("2d").putImageData(pixels, 0, 0);
  }

  // Integrate in seconds with bounded substeps even after the tab was suspended.
  function spring(x = 0, hz = 2, damping = .7) {
    const omega = 2 * Math.PI * clamp(hz, .01, 30);
    const drag = 2 * clamp(damping, 0, 3) * omega;
    return { x, v: 0, step(target, dt) {
      const elapsed = clamp(dt, 0, .1);
      const steps = Math.max(1, Math.ceil(elapsed * omega * 12));
      const h = elapsed / steps;
      for (let i = 0; i < steps; i++) {
        this.v += (omega * omega * (target - this.x) - drag * this.v) * h;
        this.x += this.v * h;
      }
      return this.x;
    }};
  }

  function tone(ctx, hz, volume = .16, seconds = 1) {
    if (volume <= 0 || !(hz > 0)) return;
    const now = ctx.currentTime;
    for (const [ratio, level, tail] of [[1, .68, 1], [2.01, .21, .56], [3.97, .11, .28]]) {
      if (ratio * hz >= ctx.sampleRate / 2) continue;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      const end = now + clamp(seconds, .08, 8) * tail;
      osc.frequency.value = hz * ratio;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(clamp(volume, 0, 1) * level, now + .008);
      gain.gain.exponentialRampToValueAtTime(.00001, end);
      osc.connect(gain).connect(ctx.destination);
      osc.onended = () => { osc.disconnect(); gain.disconnect(); };
      osc.start(now);
      osc.stop(end);
    }
  }

  // Observe width only. Updating the line height must not restart a fitting pass.
  function fit(el, min = 16, max = 200) {
    let width = 0;
    let frame = 0;
    let disposed = false;
    const line = document.createRange();
    el.style.minInlineSize = "0";
    el.style.maxInlineSize = "100%";
    el.style.overflowWrap = "anywhere";
    function resize() {
      if (!el.isConnected) return;
      // A nowrap title can force an ancestor's grid track wider than the viewport.
      // Measure the available line with wrapping enabled before testing font sizes.
      el.style.whiteSpace = "normal";
      const style = getComputedStyle(el);
      const available = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (available <= 0) return;
      el.style.whiteSpace = "nowrap";
      line.selectNodeContents(el);
      let lo = Math.floor(min), hi = Math.floor(max);
      while (hi - lo >= 1) {
        const mid = Math.ceil((lo + hi) / 2);
        el.style.fontSize = mid + "px";
        if (line.getBoundingClientRect().width > available) hi = mid - 1;
        else lo = mid;
      }
      el.style.fontSize = lo + "px";
      if (line.getBoundingClientRect().width > available) el.style.whiteSpace = "normal";
      width = el.clientWidth;
    }
    function schedule() {
      if (frame || disposed) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        resize();
      });
    }
    const observer = new ResizeObserver(() => { if (width !== el.clientWidth) schedule(); });
    const text = new MutationObserver(schedule);
    observer.observe(el);
    text.observe(el, { childList: true, characterData: true, subtree: true });
    resize();
    document.fonts.ready.then(schedule);
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      text.disconnect();
    };
  }

  return Object.freeze({ relief, spring, tone, fit });
})();
