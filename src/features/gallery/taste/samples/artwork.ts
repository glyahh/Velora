export const width = 640;
export const height = 400;

type Context = CanvasRenderingContext2D;
type Point = readonly [number, number];
type Inks = { ground: string; pale: string; middle: string; dark: string; line: string };
type Drawing = (context: Context, inks: Inks, corner: number) => Path2D;

const palettes = [
  { hue: 13, paper: "#f1ece2", rim: "#dfd3c5" },
  { hue: 201, paper: "#e9eeeb", rim: "#d4dedc" },
  { hue: 153, paper: "#f1efe4", rim: "#dedfd0" },
  { hue: 263, paper: "#efedf0", rim: "#dcd7df" },
  { hue: 37, paper: "#f2eee5", rim: "#e3d8c5" },
] as const;

const square = (x: number, y: number, w: number, h: number) =>
  `M${x} ${y}h${w}v${h}h${-w}Z`;

function mark(context: Context, points: string, color: string) {
  context.strokeStyle = color;
  context.stroke(new Path2D(points));
}

function fill(context: Context, path: string | Path2D, color: string) {
  context.fillStyle = color;
  context.fill(typeof path === "string" ? new Path2D(path) : path);
}

function disc(x: number, y: number, radius: number) {
  const path = new Path2D();
  path.arc(x, y, radius, 0, Math.PI * 2);
  return path;
}

function cornerPoint(from: Point, to: Point, radius: number): Point {
  const distance = Math.hypot(to[0] - from[0], to[1] - from[1]);
  const ratio = Math.min(0.42, radius / distance);
  return [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio];
}

function outline(points: readonly Point[], radius: number) {
  const path = new Path2D();
  const [firstX, firstY] = cornerPoint(points[0], points[points.length - 1], radius);
  path.moveTo(firstX, firstY);
  points.forEach((point, index) => {
    const previous = points[(index - 1 + points.length) % points.length];
    const next = points[(index + 1) % points.length];
    const [entryX, entryY] = cornerPoint(point, previous, radius);
    const [exitX, exitY] = cornerPoint(point, next, radius);
    path.lineTo(entryX, entryY);
    path.quadraticCurveTo(point[0], point[1], exitX, exitY);
  });
  path.closePath();
  return path;
}

function inside(context: Context, path: Path2D, color: string, draw: () => void) {
  context.save();
  context.clip(path);
  fill(context, path, color);
  draw();
  context.restore();
}

const stair: Drawing = (context, inks, corner) => {
  const form = outline([[-136, 82], [-136, -14], [-59, -14], [-59, -99], [35, -99],
    [35, -56], [121, -56], [121, 82]], corner);
  inside(context, form, inks.middle, () => {
    fill(context, "M-150 10L-48 -27L35 4L145-32V103H-150Z", inks.dark);
    fill(context, "M-150 -93H47L-23 -35L-150 11Z", inks.pale);
    fill(context, "M-145 59L-61 22L-3 48L129 2V89H-145Z", inks.middle);
    fill(context, "M-59 21L-59 85H-4V49Z", inks.pale);
    mark(context, "M-145 59L-61 22L-3 48L129 2 M-59 21V87 M-3 48V87", inks.line);
    mark(context, "M-140 10L-48-27L35 4L145-32", inks.ground);
  });
  return form;
};

const tide: Drawing = (context, inks, corner) => {
  const form = outline([[-150, 48], [-121, -64], [-22, -99], [89, -78], [147, -33],
    [147, 62], [63, 91], [-73, 84]], corner);
  inside(context, form, inks.pale, () => {
    fill(context, disc(53, -36, 52), inks.ground);
    fill(context, "M-163 26Q-107 -40-31-28T165-25V106H-163Z", inks.middle);
    fill(context, "M-163 53Q-83-12-9 24T165 12V106H-163Z", inks.dark);
    fill(context, "M-163 79Q-71 29 4 59T165 46V107H-163Z", inks.middle);
    mark(context, "M-163 52Q-83-13-9 23T165 11 M-163 78Q-71 28 4 58T165 45", inks.ground);
    mark(context, "M-163 65Q-77 9-4 41T165 29", inks.pale);
  });
  return form;
};

const aperture: Drawing = (context, inks, corner) => {
  const form = outline([[-128, -62], [-56, -102], [57, -102], [128, -62],
    [128, 54], [57, 98], [-56, 98], [-128, 54]], corner);
  inside(context, form, inks.dark, () => {
    fill(context, "M-142 88L-142-106H59L15-44Z", inks.middle);
    fill(context, "M-18 107L140-73V107Z", inks.middle);
    fill(context, disc(2, -3, 73), inks.pale);
    fill(context, disc(2, -3, 46), inks.ground);
    fill(context, disc(2, -3, 21), inks.middle);
    fill(context, disc(2, -3, 8), inks.dark);
    mark(context, "M-141 74L-56 39 M63-43L140-76 M2-96V-79 M2 73V93 M-116-3H-84 M90-3H116", inks.ground);
    mark(context, "M-34 28A49 49 0 0 0 35 35 M43-25A48 48 0 0 0-16-48", inks.line);
  });
  return form;
};

const ridge: Drawing = (context, inks, corner) => {
  fill(context, disc(-67, -70, 30), inks.pale);
  const form = outline([[-151, 74], [-78, 2], [-32, 22], [56, -99], [151, 22],
    [151, 81], [32, 93], [-88, 92]], corner);
  inside(context, form, inks.middle, () => {
    fill(context, "M-159 87L-78 2L-44 48L-32 22L56-99L47-26L12 32L30 94Z", inks.pale);
    fill(context, "M56-99L92 9L151 22L166 96L88 101L57 43L47-26Z", inks.dark);
    mark(context, "M-158 79L-78 29L-44 62L-20 25L36-25 M-138 89L-78 53L-43 78L6 29L29-5", inks.line);
    mark(context, "M64-34L97 25L161 49 M62-12L93 42L161 67 M65 17L97 60L166 86", inks.ground);
  });
  return form;
};

const folds: Drawing = (context, inks, corner) => {
  const form = outline([[-145, 46], [-101, -93], [-44, -67], [-5, -86], [38, -61],
    [79, -73], [145, -34], [116, 85], [61, 69], [14, 89], [-40, 65], [-89, 90]], corner);
  inside(context, form, inks.pale, () => {
    fill(context, "M-99-105L-44-67L-89 90L-145 46Z", inks.middle);
    fill(context, "M-5-86L38-61L14 89L-40 65Z", inks.middle);
    fill(context, "M79-73L154-36L122 100L61 69Z", inks.dark);
    mark(context, "M-101-93L-145 46 M-44-67L-89 90 M-5-86L-40 65 M38-61L14 89 M79-73L61 69", inks.line);
    mark(context, "M-8-49L22-32 M-13-27L19-9 M-18-5L15 13 M-22 18L10 36 M-29 41L8 59", inks.ground);
    mark(context, "M91-48L129-25 M87-26L124-4 M83-4L119 17 M79 18L114 38 M75 40L110 59", inks.pale);
  });
  return form;
};

const drawings: readonly Drawing[] = [stair, tide, aperture, ridge, folds];

function start(context: Context) {
  context.setTransform(2, 0, 0, 2, 0, 0);
  context.clearRect(0, 0, width, height);
  context.save();
}

export function drawPaper(context: Context, scene: number, dense: boolean) {
  start(context);
  const { paper, rim } = palettes[scene];
  const light = context.createRadialGradient(210, 80, 40, 330, 245, 420);
  light.addColorStop(0, "#faf7ef");
  light.addColorStop(0.62, paper);
  light.addColorStop(1, rim);
  context.fillStyle = light;
  context.fillRect(0, 0, width, height);
  context.lineWidth = 1;
  mark(context, square(31.5, 30.5, 577, 339), "#60534425");
  mark(context, "M31 52V30H53 M587 30H609V52 M31 348V370H53 M587 370H609V348", "#62544360");
  mark(context, "M31 199.5H46 M594 199.5H609 M319.5 30V44 M319.5 355V370", "#62544345");
  const ticks = dense && scene !== 1 && scene !== 4 ? [-7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7] : [-7, 0, 7];
  for (const tick of ticks) {
    const x = 320 + tick * 18;
    const y = tick % 7 === 0 ? 343 : 346;
    mark(context, `M${x + 0.5} ${y}V352`, "#62544365");
  }
  context.restore();
}

function grain(context: Context, shape: Path2D, seed: number) {
  context.save();
  context.clip(shape);
  for (const color of ["#251f184f", "#fff9ed7d"]) {
    const flecks = new Path2D();
    for (let index = 0; index < 2600; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const x = (seed / 0x100000000) * 320 - 160;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const y = (seed / 0x100000000) * 220 - 110;
      const size = 0.9 + (seed % 12) / 8;
      flecks.rect(x, y, size, size * 0.65);
    }
    fill(context, flecks, color);
  }
  context.restore();
}

function widget(ctx: Context, inks: Inks, scene: number, corner: number, dense: boolean) {
  const music = scene === 1;
  const tile = new Path2D();
  tile.roundRect(-196, -110, 392, 220, corner);
  fill(ctx, tile, inks.ground);
  ctx.fillStyle = inks.dark;
  ctx.font = "600 18px system-ui";
  ctx.fillText(music ? "Soundscape" : "Weekly activity", -164, -66);
  ctx.font = "600 30px system-ui";
  ctx.fillText(music ? "Tides" : "82%", -164, -26);
  if (music) {
    fill(ctx, disc(136, -49, 26), inks.dark);
    fill(ctx, "M130 -59L146 -49L130 -39Z", inks.ground);
  } else {
    mark(ctx, "M105 -37L126 -58L142 -42L166 -66M150 -66H166V-50", inks.middle);
  }
  const bars = music ? dense ? 64 : 28 : dense ? 14 : 7;
  const step = 330 / bars;
  for (let i = 0; i < bars; i++) {
    const value = music ? 10 + Math.abs(Math.cos(i * 0.85) * Math.sin(i * 0.41)) * 62
      : [24, 50, 35, 63, 49, 77, 54][Math.floor(7 * i / bars)];
    const bar = new Path2D();
    bar.roundRect(-165 + i * step, music ? 41 - value / 2 : 79 - value, step * .73, value, corner * .4);
    fill(ctx, bar, i / bars < .64 ? inks.middle : inks.pale);
  }
  return tile;
}

export function drawScene(context: Context, axis: number, scene: number, positive: boolean) {
  start(context);
  const { hue } = palettes[scene];
  const saturation = axis === 3 ? (positive ? 78 : 10) : 47;
  const lightRange = axis === 4 ? (positive ? 1.22 : 0.41) : 0.92;
  const tone = (lightness: number, chroma: number) =>
    `hsl(${hue} ${saturation * chroma}% ${61 + (lightness - 61) * lightRange}%)`;
  const inks = {
    ground: tone(92, 0.44),
    pale: tone(79, 0.68),
    middle: tone(51, 1),
    dark: tone(26, 0.74),
    line: tone(21, 0.48),
  };
  const offset = axis === 5 && positive ? (scene % 2 ? -68 : 68) : 0;
  context.translate(width / 2 + offset, 188);
  context.lineWidth = axis === 6 ? (positive ? 5 : 1.1) : 1.55;
  context.lineJoin = "round";
  context.lineCap = "round";
  const corner = axis === 7 ? (positive ? 36 : 0) : 7;
  const shape = (scene === 1 || scene === 4) && axis !== 8
    ? widget(context, inks, scene, corner, axis === 9 && positive)
    : drawings[scene](context, inks, corner);
  if (axis === 8 && positive) grain(context, shape, 94 + scene);
  context.strokeStyle = inks.line;
  context.stroke(shape);
  context.restore();
}
