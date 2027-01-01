import { invoke, isTauri } from "@tauri-apps/api/core";

// Local builds can bundle the artwork. Public builds only read verified local files.
const images = import.meta.glob<string>("./{sky.jpg,ocean.jpg,landers-peak.webp}", {
  eager: true, query: "?url", import: "default",
});

function background() {
  const canvas = document.createElement("canvas");
  canvas.width = 1920;
  canvas.height = 1152;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#060a14";
  ctx.fillRect(0, 0, 1920, 1152);
  // Align the still image with the shader's eclipse and horizon. Seed the
  // finer detail so the two crops and reduced-motion view share one scene.
  let seed = 7919;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const halo = ctx.createRadialGradient(963, 438, 0, 963, 438, 800);
  for (const [at, color] of [[0, "#020409"], [.278, "#050912"], [.31, "#132942"],
    [.32, "#78b9fb"], [.322, "#f3f8ff"], [.326, "#83b7e3"], [.39, "#ccdef1"],
    [.52, "#36567f"], [.74, "#13203b"], [1, "#060a14"]] as const) {
    halo.addColorStop(at, color);
  }
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 1920, 540);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, 1920, 540);
  ctx.clip();
  for (let i = 0; i < 1100; i++) {
    const a = Math.PI - .4 + random() * 3.94;
    const r = 258 + 310 * random() ** 2;
    ctx.beginPath();
    ctx.arc(963, 438, r, a, a + random() * .54);
    ctx.lineWidth = .4 + random() ** 3 * 4;
    ctx.strokeStyle = random() < .5 ? "#0413321a" : a > 4.8 ? "#ffd5a631" : "#bedfff28";
    ctx.stroke();
  }
  for (let i = 0; i < 5800; i++) {
    const x = random() * 1920, y = random() * 540;
    if (Math.hypot(x - 963, y - 438) < 267) continue;
    const size = .6 + random() ** 9 * 2.8;
    ctx.globalAlpha = random() * .78;
    ctx.fillStyle = random() < .1 ? "#ffe1bc" : "#cae3ff";
    ctx.fillRect(x, y, size, size);
  }
  ctx.restore();
  for (let y = 540; y < 1152; y++) {
    const depth = (y - 540) / 612;
    const reflection = ctx.createLinearGradient(0, 0, 1920, 0);
    const offset = (.01 + depth * .052) * (random() - .5) + .01 * Math.cos(y * .32);
    for (const [at, color] of [[0, "#060a14"], [.25, "#20385c"], [.35, "#a9d5ff"],
      [.42, "#070d1c"], [.58, "#070d1c"], [.65, "#a9d5ff"], [.75, "#20385c"], [1, "#060a14"]] as const) {
      reflection.addColorStop(at === 0 || at === 1 ? at : at + offset, color);
    }
    ctx.globalAlpha = Math.exp((540 - y) / 365) * (.7 + .3 * random());
    ctx.fillStyle = reflection;
    ctx.fillRect(0, y, 1920, 1);
    for (let i = 0; i < 20; i++) {
      const x = (i % 2 ? 672 : 1248) + (random() + random() - 1) * (145 + 220 * depth);
      ctx.globalAlpha = (1 - depth) ** 2 * random() ** 3 * .62;
      ctx.fillStyle = "#e5f2ff";
      ctx.fillRect(x, y, (3 + depth * 80) * random(), 1 + depth * 2);
    }
  }
  return canvas;
}

function sources() {
  const sky = images["./sky.jpg"], ocean = images["./ocean.jpg"];
  if (sky && ocean) return { sky, ocean };
  const base = background();
  function portrait() {
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1920;
    const ctx = canvas.getContext("2d")!;
    ctx.translate(1080, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(base, 0, 0);
    return canvas.toDataURL("image/jpeg", .93);
  }
  return { sky: sky ?? portrait(), ocean: ocean ?? base.toDataURL("image/jpeg", .93) };
}

export let sky: string;
export let ocean: string;
export let mountain: string | undefined;
export let boardImage = import.meta.glob<string>("/src/features/gallery/agent-board.jpg", {
  eager: true, query: "?url", import: "default",
})["/src/features/gallery/agent-board.jpg"];

export async function prepareArtwork() {
  if (isTauri()) {
    await Promise.all(["sky.jpg", "ocean.jpg", "landers-peak.webp", "agent-board.jpg"].map(async name => {
      const url = await invoke<string>("local_art", { name }).catch(() => null);
      if (!url) return;
      if (name === "agent-board.jpg") boardImage = url;
      else images["./" + name] = url;
    }));
  }
  ({ sky, ocean } = sources());
  mountain = images["./landers-peak.webp"];
}
