// Only these three local files may be embedded. A clean checkout uses the
// existing animated shader with a procedural base and no sample card.
const images = import.meta.glob<string>("./{sky.jpg,ocean.jpg,landers-peak.webp}", {
  eager: true, query: "?url", import: "default",
});

function background(portrait: boolean) {
  const canvas = document.createElement("canvas");
  canvas.width = portrait ? 1080 : 1920;
  canvas.height = portrait ? 1920 : 1152;
  const ctx = canvas.getContext("2d")!;
  if (portrait) {
    ctx.translate(1080, 0);
    ctx.rotate(Math.PI / 2);
  }
  ctx.fillStyle = "#060a14";
  ctx.fillRect(0, 0, 1920, 1152);
  const halo = ctx.createRadialGradient(960, 438, 245, 960, 438, 740);
  for (const [at, color] of [[0, "#020409"], [.035, "#78b9fb"], [.18, "#edf1ff"],
    [.39, "#436596"], [.7, "#152544"], [1, "#060a14"]] as const) {
    halo.addColorStop(at, color);
  }
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, 1920, 566);
  for (let y = 566; y < 1152; y++) {
    const reflection = ctx.createLinearGradient(0, 0, 1920, 0);
    const offset = .02 * Math.sin(y * 18.7) + .01 * Math.cos(y * .32);
    for (const [at, color] of [[0, "#060a14"], [.25, "#20385c"], [.34, "#a9d5ff"],
      [.42, "#070d1c"], [.58, "#070d1c"], [.66, "#a9d5ff"], [.75, "#20385c"], [1, "#060a14"]] as const) {
      reflection.addColorStop(at === 0 || at === 1 ? at : at + offset, color);
    }
    ctx.globalAlpha = Math.exp((566 - y) / 365) * (.8 + .19 * Math.cos(y * 2.47));
    ctx.fillStyle = reflection;
    ctx.fillRect(0, y, 1920, 1);
  }
  return canvas.toDataURL("image/jpeg", .93);
}

export const sky = images["./sky.jpg"] ?? background(true);
export const ocean = images["./ocean.jpg"] ?? background(false);
export const mountain = images["./landers-peak.webp"];
