const storedIds = new Set([
  "single-focus",
  "warm-paper",
  "cool-depth",
  "warm-contrast",
  "cool-accent",
  "grid-site",
  "fluid-site",
  "bloom-site",
  "site-sans",
  "site-serif",
  "site-bold",
  "site-calm",
  "grid-files",
  "stage-files",
  "list-files",
  "physical-player",
  "index",
  "flip",
  "orbit",
  "paper",
  "prism",
  "dome",
  "rise",
  "ink",
  "flight",
  "music-dark",
  "music-light",
  "work-dark",
  "work-light",
  "snap",
  "flow",
  "dark",
  "light",
  "disc",
  "wave",
  "sidebar",
  "tabs",
  "compact",
  "soft",
  "spring",
  "serif",
  "sans",
  "bold",
  "calm",
  "analog",
  "slider",
]);
type Axis = "tone" | "form" | "font" | "scale";
type Kind = "piece" | "desk" | "clock" | "music" | "lamp" | "mark" | "edition" | "reader";
export type Option = {
  id: string;
  type: Kind;
  piece?: Piece;
  layout?: string;
  style?: string;
  color?: string;
  project?: boolean;
  axis?: Axis;
};
export type Answer = "neither" | "same" | "skip" | "either" | { pick: string[] };
type Step = { id: string; choice: Answer };
type Evidence = { choice: Answer; repeats: number };
export type Study = {
  version: 6;
  seed: number;
  reduced: boolean;
  path: Step[];
  confirmed: string[];
  memory: Record<string, Evidence>;
  seen: boolean;
  repeat: boolean;
};
export type Command = Answer | "undo" | "restart";
const cards = (type: Kind, ids: readonly string[], extra: Partial<Option> = {}) =>
  ids.map((id) => ({ id, type, ...extra }));
export function start(seed: number, reduced = false): Study {
  return { version: 6, seed, reduced, path: [], confirmed: [], memory: {}, seen: false, repeat: false };
}
function question(id: string, title: string, options: Option[], key = id) {
  return { id, title, options, key, limit: 1 };
}
const sets = {
  site: ["grid-site", "fluid-site", "bloom-site"],
  folio: ["grid-files", "stage-files", "list-files"],
  decks: ["sleeve", "spectrum", "reels"],
  clocks: ["index", "flip", "orbit"],
  lights: ["paper", "prism", "dome"],
  saves: ["rise", "ink", "flight"],
} as const;
export type Collection = keyof typeof sets;
export type Piece = { collection: Collection; variant: number };
function collection(type: Collection) {
  return sets[type].map(
    (id, variant): Option => ({ type: "piece", id, piece: { collection: type, variant } }),
  );
}
const fonts = ["serif", "sans"],
  sizes = ["calm", "bold"],
  tones = ["light", "dark"],
  forms = ["disc", "wave"];
const groups: Record<string, readonly string[]> = {
  ...sets,
  navigation: ["sidebar", "tabs", "compact"],
  isolate: forms,
  check: fonts,
  work: tones,
  music: tones,
  edition: sizes,
};
for (const id of sets.site) {
  groups[id + "-font"] = fonts;
  groups[id + "-scale"] = sizes;
  groups[id + "-palette"] = ["original", "alternate"];
}
function value(c?: Answer) {
  return typeof c === "object" ? c.pick[0] : undefined;
}
function remembered(s: Study, key: string) {
  return value(s.memory[key]?.choice);
}
function plan(s: Study) {
  const qs: ReturnType<typeof question>[] = [];
  const add = (...args: Parameters<typeof question>) => qs.push(question(...args));
  const result = (id: string) => s.path.find((x) => x.id === id)?.choice;
  const pick = (id: string) => value(result(id));
  const site = pick("site"),
    library = pick("folio"),
    music = pick("decks"),
    clock = pick("clocks");
  add("site", "哪一版，让你想继续往下看？", collection("site"));
  if (site) {
    const selected = collection("site").find((o) => o.id === site)!;
    const previousFont = remembered(s, site + "-font");
    const palette = site + "-palette";
    const measureScale = !!previousFont || s.memory[site + "-font"]?.choice === "same";
    const axis = measureScale ? "scale" : "font";
    const headline = () =>
      add(
        "headline",
        measureScale ? "标题多大更合适？" : "同一页，你会留下哪种字体？",
        (measureScale ? sizes : fonts).map((id) => ({
          ...selected,
          id,
          axis,
          style: previousFont,
          color: pick("palette") ?? remembered(s, palette),
        })),
        site + "-" + axis,
      );
    const colors = () =>
      add(
        "palette",
        "同一版面，哪组颜色更打动你？",
        groups[palette].map((id) => ({
          ...selected,
          id,
          color: id,
          style: measureScale ? previousFont : pick("headline"),
        })),
        palette,
      );
    // Probe the feature bundled with the strongest visual difference first.
    const probeColor = !s.memory[palette] || s.memory[palette].choice === "either";
    if (site === "grid-site" && probeColor) colors();
    headline();
    if (site !== "grid-site" && probeColor) colors();
  } else if (result("site") === "neither") {
    add("edition", "换个方向，哪张封面更耐看？", cards("edition", sizes));
  }
  const libraryProbe = () => {
    add("folio", "整理同一组作品，你更想用哪款？", collection("folio"));
    if (library && !(site === "grid-site" && music)) {
      if (library === "stage-files" || remembered(s, "folio") === library)
        add(
          "work",
          "换到工作台，你更愿意用哪版？",
          cards("desk", tones, { layout: remembered(s, "navigation") ?? "tabs" }),
        );
      else add("navigation", "换到任务清单，哪种布局更顺手？", cards("desk", groups.navigation));
    }
  };
  const playerProbe = () => {
    add("decks", "试着切歌，哪种布局更顺手？", collection("decks"));
    if (
      music &&
      (!site || site === "grid-site" || !library || (music === "sleeve" && site === "fluid-site"))
    ) {
      if (remembered(s, "decks") === music || (music === "reels" && site === "fluid-site"))
        add(
          "music",
          "听同一首歌，你会留下哪种底色？",
          cards("music", tones, {
            style: remembered(s, "isolate") ?? (music === "spectrum" ? "wave" : "disc"),
          }),
        );
      else
        add(
          "isolate",
          "同一底色，你会留下哪种播放界面？",
          cards("music", forms, { color: music === "spectrum" ? "dark" : "light" }),
        );
    }
  };
  if (site === "grid-site" || result("site") === "neither") {
    playerProbe();
    libraryProbe();
  } else {
    libraryProbe();
    playerProbe();
  }
  // Spend the remaining comparisons on either the material or the time display, and a transfer check.
  const physical = music === "reels" || music === "sleeve";
  if (site || library || music) {
    if ((!site || !music || !library) && (!physical || !site))
      add("clocks", "专注时，你想怎么看时间？", collection("clocks"));
    if (
      (physical &&
        (!site ||
          !library ||
          (pick("isolate") === "disc" && (site === "fluid-site" || music === "reels")))) ||
      clock === "flip"
    )
      add("lights", "入夜后，你会点亮哪盏灯？", collection("lights"));
    if (!s.reduced) add("saves", "试着收藏，哪种反馈更合心意？", collection("saves"));
  }
  const font = pick("headline");
  const predicted = font && fonts.includes(font) ? font : undefined;
  if (predicted && qs.length < 10) add("check", "换到阅读器，你会选哪版？", cards("reader", fonts));
  return { q: qs[s.path.length], total: qs.length, predicted };
}
function order(opts: Option[], seed: number) {
  const copy = opts.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor((seed / 4294967296) * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
export function selections(s: Study): Option[] {
  return s.path.flatMap(({ choice, id }, i) => {
    if (typeof choice !== "object" || id === "check") return [];
    const { q } = plan({ ...s, path: s.path.slice(0, i) });
    return q?.options.filter((o) => choice.pick.includes(o.id)) ?? [];
  });
}

// Evidence is indexed by the comparison, not by the winning object.
// Repeating the same card never supplies a second independent observation.
const advice = {
  serif: "展示标题可用有笔锋的衬线字，正文保持易读",
  sans: "展示标题可用轮廓清晰的无衬线字",
  bold: "拉开标题和正文的字号层次",
  calm: "压低标题的视觉重量，给内容留足空间",
  sidebar: "让筛选与内容各有位置，切换时保留浏览位置",
  compact: "同类信息紧凑对齐，缩短扫读距离",
  light: "工具区可用浅底和深色文字",
  dark: "工具区可用深底和浅色文字",
  "single-focus": "让一处主体完整展开，次要内容随操作出现",
  "warm-paper": "浅暖底上保留柔和的明暗过渡，深色细节保持清楚",
  "cool-depth": "以冷色拉开前后景，最亮处只给主体",
  "warm-contrast": "用暖色与深色建立大块明暗对比",
  "cool-accent": "可在浅底上用少量清冷的高彩色引导视线",
};
type Signal = keyof typeof advice;

function supported(memory: Study["memory"], verifiedFont?: string): Signal[] {
  const pick = (key: string) => value(memory[key]?.choice);
  const out: Signal[] = [];
  const site = pick("site");
  if (site) {
    const font = pick(site + "-font");
    if (font && font === verifiedFont && font === pick("check") && (font === "serif" || font === "sans"))
      out.push(font);
    const size = pick(site + "-scale");
    if (size && size === pick("edition") && (size === "bold" || size === "calm")) out.push(size);
  }
  if (pick("folio") === "grid-files" && pick("navigation") === "sidebar") out.push("sidebar");
  if (pick("folio") === "list-files" && pick("navigation") === "compact") out.push("compact");
  const tone = pick("work");
  if (tone && tone === pick("music") && (tone === "light" || tone === "dark")) out.push(tone);
  // A selected palette is only a hypothesis. Require another context with
  // the same quality. Explicit tone answers outweigh a bundled comparison.
  const palette = site && pick(site + "-palette");
  const deck = pick("decks"),
    lamp = pick("lights"),
    folio = pick("folio");
  const tones = [tone, pick("music")];
  if (site === "fluid-site" && folio === "stage-files") out.push("single-focus");
  if (
    site === "fluid-site" &&
    palette === "original" &&
    !tones.includes("light") &&
    (lamp === "prism" || (deck === "spectrum" && pick("isolate") !== "disc"))
  )
    out.push("cool-depth");
  if (site === "grid-site" && palette === "original" && (lamp === "dome" || pick("clocks") === "flip"))
    out.push("warm-contrast");
  if (
    site === "grid-site" &&
    palette === "alternate" &&
    !tones.includes("dark") &&
    (folio === "list-files" || lamp === "paper")
  )
    out.push("warm-paper");
  if (site === "bloom-site" && palette === "alternate" && lamp === "prism" && !tones.includes("dark"))
    out.push("cool-accent");
  return out;
}

function merge(s: Study) {
  const memory = { ...s.memory };
  for (const [i, step] of s.path.entries()) {
    const { choice } = step;
    if (choice === "skip") continue;
    const { key } = plan({ ...s, path: s.path.slice(0, i) }).q!;
    const last = memory[key];
    const again =
      last &&
      (choice === last.choice || (typeof choice === "object" && value(last.choice) === value(choice)));
    if (key === "decks" && !again) {
      delete memory.isolate;
      delete memory.music;
    }
    memory[key] = { choice, repeats: again ? Math.min(last.repeats + 1, 9) : 1 };
  }
  const matched = s.path.find((x) => x.id === "check");
  const oldFont = s.confirmed.find((id) => fonts.includes(id));
  const verified = matched
    ? s.repeat
      ? undefined
      : value(matched.choice)
    : remembered(s, "site") === value(memory.site?.choice)
      ? oldFont
      : undefined;
  return { memory, confirmed: supported(memory, verified) };
}
export function screen(s: Study) {
  const { q, total, predicted } = plan(s);
  if (q)
    return {
      kind: "ask" as const,
      ...q,
      options: order(q.options, s.seed + s.path.length * 101),
      index: s.path.length + 1,
      total,
    };
  const transfer = s.path.find((x) => x.id === "check");
  const reply = value(transfer?.choice);
  const verdict = !transfer
    ? "unknown"
    : s.repeat
      ? "repeat"
      : !reply
        ? "abstain"
        : reply === predicted
          ? "hit"
          : "miss";
  const { confirmed, memory } = merge(s);
  return {
    kind: "review" as const,
    verdict,
    total,
    confirmed,
    memory,
    rules: confirmed.map((id) => ({ id, text: advice[id] })),
  };
}
function invalid(): never {
  throw Error("审美记录格式无效");
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function normalize(q: ReturnType<typeof question>, c: unknown): Answer {
  if (c === "neither" || c === "same" || c === "skip" || (c === "either" && q.options.length === 2)) return c;
  if (!isRecord(c) || !Array.isArray(c.pick)) invalid();
  const ids = c.pick;
  if (
    !ids.length ||
    ids.length > q.limit ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !q.options.some((o) => o.id === id))
  )
    invalid();
  return { pick: [...ids].sort() };
}
function transition(s: Study, path: Study["path"]): Study {
  const out = { ...s, path };
  if (plan(out).q?.id === "check") {
    out.repeat = s.seen;
    out.seen = true;
  }
  return out;
}
export function answer(s: Study, id: string, choice: Answer): Study {
  if (plan(s).q?.id !== id) invalid();
  return apply(s, choice);
}
export function apply(s: Study, cmd: Command): Study {
  if (cmd === "restart")
    return {
      ...start((s.seed + 2654435769) >>> 0, s.reduced),
      confirmed: s.confirmed,
      memory: s.memory,
      seen: s.seen,
    };
  if (cmd === "undo" && s.path.length) return transition(s, s.path.slice(0, -1));
  const { q } = plan(s);
  if (!q) invalid();
  return transition(s, [...s.path, { id: q.id, choice: normalize(q, cmd) }]);
}
export function restoreStudy(raw: unknown): Study {
  if (
    !isRecord(raw) ||
    typeof raw.version !== "number" ||
    ![3, 4, 5, 6].includes(raw.version) ||
    typeof raw.seed !== "number" ||
    raw.seed !== raw.seed >>> 0 ||
    typeof raw.reduced !== "boolean" ||
    typeof raw.seen !== "boolean" ||
    typeof raw.repeat !== "boolean" ||
    !Array.isArray(raw.path) ||
    raw.path.length > 10 ||
    !Array.isArray(raw.confirmed) ||
    new Set(raw.confirmed).size !== raw.confirmed.length ||
    raw.confirmed.some((id) => typeof id !== "string" || !storedIds.has(id))
  )
    invalid();
  let s = { ...start(raw.seed, raw.reduced), confirmed: raw.confirmed.slice() } as Study;
  if (raw.version !== 6) return s;
  if (!isRecord(raw.memory)) invalid();
  for (const [key, e] of Object.entries(raw.memory)) {
    if (
      !Object.hasOwn(groups, key) ||
      !isRecord(e) ||
      typeof e.repeats !== "number" ||
      !Number.isInteger(e.repeats) ||
      e.repeats < 1 ||
      e.repeats > 9
    )
      invalid();
    const choice = normalize(question(key, "", cards("piece", groups[key])), e.choice);
    if (choice === "skip") invalid();
    s.memory[key] = { choice, repeats: e.repeats };
  }
  for (const item of raw.path) {
    const q = plan(s).q;
    if (!q || !isRecord(item) || item.id !== q.id) invalid();
    s = apply(s, normalize(q, item.choice));
  }
  if ((s.seen || raw.repeat) && !raw.seen) invalid();
  const restored = { ...s, seen: raw.seen, repeat: raw.repeat };
  return plan(restored).q ? restored : finish(restored)!.saved;
}
export function finish(s: Study) {
  const result = screen(s);
  if (result.kind === "ask") return;
  const { confirmed, memory } = result;
  if (s.path.every((x) => x.choice === "skip"))
    return { saved: { ...apply(s, "restart"), seed: s.seed }, changed: false };
  return {
    saved: apply({ ...s, confirmed, memory }, "restart"),
    changed: true,
  };
}
// Choose a commission independently of the examples shown or selected.
// The seed belongs to the round, not to a model or a user's answer.
const commissions = [
  [
    "做一件可交互的风场作品《风迹》。",
    "用细线束沿连续曲线汇聚、分叉，疏密表现风速。拖动改变风向，松手后平缓归位。",
  ],
  [
    "做一个可翻阅的城市夜行指南《夜渡》。",
    "用一条手绘水岸线串起三座码头。选站时沿航线推进，切换地点短文，保留起点与返回路径。",
  ],
  [
    "做一本可交互的植物图鉴《叶脉》。",
    "画出三片轮廓各异的叶子，主脉分出渐细的侧脉。滑过局部放大，切换标本同步更新名称与特征。",
  ],
  [
    "做一个可交互的纸艺展《折光》。",
    "用不同折面的明暗和窄投影塑造一张连续折纸。拖动光源改变明暗，可切换三种折法。",
  ],
  [
    "做一扇可交互的山景窗《远岫》。",
    "用不规则山脊和逐层减弱的对比拉开景深。拖动横轴切换晨昏，水中倒影和光线同步变化。",
  ],
  [
    "做一册可翻动的版画集《潮痕》。",
    "用有疏有密的等高线刻出潮滩，给三幅版画不同的轮廓。可拖动翻页，按住看刻线细节。",
  ],
] as const;
function recommendations(s: Study) {
  // A legacy list, a raw ID or a photo of the winner is never authority on its own.
  return supported(
    s.memory,
    s.confirmed.find((k) => fonts.includes(k)),
  ).filter((k) => s.confirmed.includes(k));
}
const typeSignals = new Set<Signal>(["serif", "sans", "calm", "bold"]);
const layoutSignals = new Set<Signal>(["sidebar", "compact"]);
const contrastSignals = new Set<Signal>([
  "light",
  "dark",
  "cool-depth",
  "warm-paper",
  "cool-accent",
  "warm-contrast",
]);
export function confirmedText(s: Study, brief: string) {
  const display =
    /网站|网页|首页|主页|展览|画廊|作品集|海报|图鉴|阅读|封面|landing|website|portfolio|poster/i.test(brief);
  const browse = /筛选|列表|目录|管理器|档案|图库|书架|清单|dashboard|catalog/i.test(brief);
  const tool = browse || /工具|工作台|应用|编辑器|播放器|面板|dashboard|editor|player/i.test(brief);
  if (
    !brief.trim() ||
    /只改|只调|仅改|保持原|别改|保留原|不要参考|忽略偏好|不参考|不用偏好|说明一下|解释一下/.test(brief)
  )
    return "";
  return recommendations(s)
    .filter((id) => {
      if (typeSignals.has(id)) return display && !/字体|衬线|字号|字重|排版|\bfont/i.test(brief);
      if (layoutSignals.has(id)) return browse && !/布局|侧栏|紧凑|留白|密度/.test(brief);
      if (id === "single-focus") return display && !/布局|网格|列表|多栏|排版/.test(brief);
      const inScope = id === "light" || id === "dark" ? tool : display;
      return inScope && !/色|冷暖|白底|黑底|夜间|明暗|主题|#|theme|dark|light/i.test(brief);
    })
    .slice(0, 2)
    .map((k) => advice[k])
    .join("。");
}
export function creationBrief(s?: Study, manual = false) {
  const index = (s?.seed ?? 0) % commissions.length;
  const [task, idea] = commissions[index];
  const signals = !s || manual ? [] : recommendations(s);
  const cues = signals
    .filter((id) => !layoutSignals.has(id) || [1, 2, 5].includes(index))
    .filter((id) => id !== "warm-paper" || index !== 1)
    .filter((id, i, list) => !contrastSignals.has(id) || list.findIndex((v) => contrastSignals.has(v)) === i)
    .slice(0, 2);
  return (
    task +
    idea +
    "首屏让主视觉占主导，控制区让出视线。只保留能操作的控件，窄屏也能用。" +
    (cues.length ? "可酌情尝试" + cues.map((id) => advice[id]).join("，") + "。" : "") +
    (s?.reduced ? "用直接状态切换，减少位移动画。" : "")
  );
}
export function referenceKey(s: Study) {
  const features = recommendations(s).filter((id) => typeSignals.has(id));
  if (!features.includes("serif") && !features.includes("sans")) return;
  return features.length ? features.join("-") : undefined;
}
