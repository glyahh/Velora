const smooth = (x) => {
  x = Math.min(1, Math.max(0, x));
  return x * x * (3 - 2 * x);
};
export function starField(home, film, layer, picture, signal, surface = film) {
  const sky = document.createElement("canvas");
  sky.setAttribute("aria-hidden", "true");
  sky.style.cssText =
    "position:absolute;inset:0;pointer-events:none;width:100%;height:100%;mix-blend-mode:screen";
  surface.append(sky);
  const ctx = sky.getContext("2d");
  const atlas = document.createElement("canvas");
  atlas.width = 320;
  atlas.height = 64;
  const g = atlas.getContext("2d");
  for (const [i, rgb] of [
    "107,170,255",
    "154,213,255",
    "192,222,255",
    "255,195,146",
    "255,237,209",
  ].entries()) {
    const x = i * 64 + 32;
    const grad = g.createRadialGradient(x, 32, 0, x, 32, 31);
    for (const [a, k] of [
      [0, 1],
      [0.049, 1],
      [0.095, 0.88],
      [0.14, 0.44],
      [0.24, 0.18],
      [0.44, 0.061],
      [0.74, 0.02],
      [1, 0],
    ])
      grad.addColorStop(a, "rgba(" + rgb + "," + k + ")");
    g.fillStyle = grad;
    g.fillRect(64 * i, 0, 64, 64);
    g.beginPath();
    g.arc(x, 32, 2.18, 0, 6.2832);
    g.fillStyle = "white";
    g.fill();
  }
  let seed = 113;
  const rng = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const tau = Math.PI * 2;
  const stars = [];
  for (let i = 0; i < 6150; i++) {
    const band = rng(),
      rad = 0.293 + Math.pow(rng(), 1.95) * 0.37;
    let a = -Math.PI - 0.27 + rng() * (Math.PI + 0.53);
    let x = Math.cos(a) * rad,
      y = Math.sin(a) * rad;
    if (band < 0.25) {
      x = rng() * 1.77 - 0.885;
      y = 0.117 - rng() * 0.61;
    }
    if (band > 0.85) {
      const j = Math.floor(rng() * 26);
      a = -3.29 + 0.129 * j + (rng() + rng() - 1) * 0.15;
      const r =
        0.354 + 0.087 * Math.cos(j * 17.2) + (rng() + rng() - 1) * 0.065;
      x = Math.cos(a) * r;
      y = Math.sin(a) * r;
    }
    const r = Math.hypot(x, y);
    if (y > 0.107 || r < 0.285) continue;
    const size = rng(),
      big = size > 0.987 && r > 0.353,
      mid = size > 0.877;
    const color = rng();
    stars.push({
      x,
      y,
      r,
      k: big
        ? color > 0.54
          ? 3
          : 1
        : color > 0.94
          ? 4
          : color > 0.86
            ? 3
            : Math.floor(rng() * 3),
      power: big
        ? 0.86 + rng() * 0.13
        : mid
          ? 0.55 + rng() * 0.41
          : 0.23 + rng() * 0.53,
      radius: big
        ? 1.27 + rng() * 1.38
        : mid
          ? 0.61 + rng() * 0.46
          : 0.29 + rng() * 0.42,
      depth: 0.43 + rng() * 0.57,
      dx: 0,
      dy: 0,
      phase: tau * rng(),
      rate: 1 + Math.floor(rng() * 3),
    });
  }
  let aim = null,
    previous = 0,
    w = 0,
    h = 0,
    ratio = 1,
    unit = 1,
    cx = 0,
    cy = 0;
  function fitStars() {
    w = film.clientWidth;
    h = film.clientHeight;
    ratio = Math.min(2, Math.max(devicePixelRatio, 1.25));
    sky.width = w * ratio;
    sky.height = h * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.globalCompositeOperation = "lighter";
    unit = layer.clientWidth || picture.clientWidth || h;
    cx = w * 0.5 + 0.003 * unit;
    cy = h * 0.48 - 0.094 * unit;
  }
  function reset() {
    aim = null;
    previous = 0;
    for (const s of stars) {
      s.dx = 0;
      s.dy = 0;
    }
  }
  home.addEventListener(
    "pointermove",
    (e) => {
      if (document.hidden) return;
      const b = film.getBoundingClientRect();
      aim = [
        ((e.clientX - b.x) * w) / b.width,
        ((e.clientY - b.y) * h) / b.height,
      ];
    },
    { signal },
  );
  home.addEventListener(
    "pointerleave",
    () => {
      aim = null;
    },
    { signal },
  );
  function draw(t) {
    if (!w || w !== film.clientWidth || h !== film.clientHeight) fitStars();
    const dt = Math.max(0, t - previous);
    previous = t;
    const point = aim;
    const angle = ((t % 10) * tau) / 10;
    const range = Math.max(63, Math.min(120, unit * 0.139));
    const depthScale = Math.min(1.55, Math.max(0.79, unit / 750));
    const onset = 0.26 + 0.74 * smooth((t - 0.14) / 1.9);
    const drift = 0.008 * (1 - Math.cos(angle));
    const weight = 1 - Math.exp(-dt / 0.21),
      settle = 1 - Math.exp(-dt / 0.51);
    ctx.clearRect(0, 0, w, h);
    let moved = 0,
      max = 0;
    for (const s of stars) {
      const arc = 0.008 * Math.sin(angle + s.phase) * s.depth;
      const bx =
        cx + unit * ((s.x - arc * s.y) * (1 + drift) - 0.003 * Math.sin(angle));
      const by = cy + unit * ((s.y + arc * s.x) * (1 + drift) - 0.115 * drift);
      if (bx < -25 || bx > w + 25 || by < -25 || by > h * 0.51) continue;
      let ax = 0,
        ay = 0;
      if (point) {
        const x = bx - point[0],
          y = by - point[1];
        const dd = x * x + y * y;
        if (dd < range * range) {
          const dist = Math.sqrt(dd);
          const speed =
            ((0.54 + 0.46 * s.depth) *
              0.192 *
              range *
              (1 - smooth(dist / range))) /
            (dist + 3);
          ax = x * speed;
          ay = y * speed;
        }
      }
      const ease = ax || ay ? weight : settle;
      s.dx += (ax - s.dx) * ease;
      s.dy += (ay - s.dy) * ease;
      if (Math.abs(s.dx) < 0.012 && Math.abs(s.dy) < 0.012) s.dx = s.dy = 0;
      if (s.dx * s.dx + s.dy * s.dy > 1) moved++;
      max = Math.max(max, s.dx * s.dx + s.dy * s.dy);
      const x = bx + s.dx,
        y = by + s.dy;
      const side = 1 - 0.53 * smooth((s.r - 0.49) / 0.38);
      const altitude = 1 - smooth((y - cy - unit * 0.032) / (0.077 * unit));
      const edge = smooth((Math.hypot(x - cx, y - cy) / unit - 0.284) / 0.085);
      const glow = 0.87 + 0.13 * Math.cos(angle * s.rate + s.phase);
      const opacity = side * altitude * onset * edge * glow * s.power;
      if (opacity < 0.025) continue;
      const r = s.radius * depthScale * 9.4;
      ctx.globalAlpha = opacity;
      ctx.drawImage(atlas, s.k * 64, 0, 64, 64, x - r, y - r, 2 * r, 2 * r);
    }
    draw.stats = { moved, max: Math.sqrt(max) };
  }
  signal.addEventListener("abort", () => sky.remove());
  let fade;
  return {
    draw,
    reset,
    fitStars,
    setFade(value) {
      if (fade === value) return;
      fade = value;
      if (value === 1) sky.style.removeProperty("opacity");
      else sky.style.opacity = String(value);
    },
  };
}
