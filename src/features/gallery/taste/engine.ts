export const TASTE_AXES = [
  "density",
  "tension",
  "energy",
  "materiality",
  "cognitiveEntry",
] as const;

export type TasteAxis = (typeof TASTE_AXES)[number];
export type TasteCapsule = "utility" | "editorial" | "expressive";

export type AxisStats = {
  sumW: number;
  sumWX: number;
  sumWX2: number;
  updatedAtMs: number;
};

export type AxisEvaluation = {
  sumW: number;
  mean: number;
  empiricalVar: number;
  uncertainty: number;
  active: boolean;
};

export type AversionRule = {
  id: string;
  label: string;
  positiveReplacement: string;
  confirmedCount: number;
  conflictPattern?: string;
};

export type SpecimenRef = {
  id: string;
  title: string;
  essence: string;
  spatialRelation: string;
  doNotCopy: string;
};

export type TasteState = {
  version: 1;
  capsules: Record<TasteCapsule, Record<TasteAxis, AxisStats>>;
  aversions: AversionRule[];
  recentSummaries: string[];
  completedCount: number;
};

export type SandboxTrigger = {
  axis: TasteAxis;
  from: number;
  to: number;
  delta: number;
};

export type SandboxResult = {
  sandboxed: boolean;
  triggers: SandboxTrigger[];
};

export type SurpriseLeap = {
  leapAxis: TasteAxis;
  from: number;
  target: number;
  delta: number;
  lockedAxes: TasteAxis[];
  inBounds: boolean;
};

const PRIOR_W = 1.5;
const HALF_LIFE_DAYS = 90;
const ACTIVE_MIN_W = 1.8;
const ACTIVE_MAX_U = 0.48;
const SANDBOX_LINF_THRESHOLD = 0.85;
const MAX_RECENT_SUMMARIES = 5;

function clamp(value: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, value));
}

function round(value: number, digits = 3) {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
}

export function createAxis(priorMean = 0, priorStrength = 0, nowMs = 0): AxisStats {
  const mean = clamp(priorMean, -1, 1);
  const weight = Math.max(0, priorStrength);
  return {
    sumW: weight,
    sumWX: weight * mean,
    sumWX2: weight * mean * mean,
    updatedAtMs: nowMs,
  };
}

export function createCapsule(
  priors: Partial<Record<TasteAxis, { mean: number; weight: number }>> = {},
  nowMs = 0,
): Record<TasteAxis, AxisStats> {
  const out = {} as Record<TasteAxis, AxisStats>;
  for (const axis of TASTE_AXES) {
    const prior = priors[axis];
    out[axis] = prior ? createAxis(prior.mean, prior.weight, nowMs) : createAxis(0, 0, nowMs);
  }
  return out;
}

export function createTasteState(nowMs = Date.now()): TasteState {
  return {
    version: 1,
    capsules: {
      utility: createCapsule({}, nowMs),
      editorial: createCapsule({}, nowMs),
      expressive: createCapsule({}, nowMs),
    },
    aversions: [],
    recentSummaries: [],
    completedCount: 0,
  };
}

export function decayAxis(axis: AxisStats, nowMs: number, halfLifeDays = HALF_LIFE_DAYS): AxisStats {
  if (!axis.updatedAtMs || nowMs <= axis.updatedAtMs) return { ...axis };
  const days = (nowMs - axis.updatedAtMs) / (86400 * 1000);
  const factor = Math.pow(0.5, days / halfLifeDays);
  return {
    sumW: axis.sumW * factor,
    sumWX: axis.sumWX * factor,
    sumWX2: axis.sumWX2 * factor,
    updatedAtMs: nowMs,
  };
}

export function observeAxis(axis: AxisStats, value: number, weight: number, nowMs: number): AxisStats {
  if (!(weight > 0)) {
    throw new Error("Non-positive weights are forbidden; use Layer 0 AversionRule instead.");
  }
  const decayed = decayAxis(axis, nowMs);
  const clamped = clamp(value, -1, 1);
  return {
    sumW: decayed.sumW + weight,
    sumWX: decayed.sumWX + weight * clamped,
    sumWX2: decayed.sumWX2 + weight * clamped * clamped,
    updatedAtMs: nowMs,
  };
}

export function evalAxis(axis: AxisStats, nowMs = axis.updatedAtMs): AxisEvaluation {
  const decayed = nowMs > axis.updatedAtMs ? decayAxis(axis, nowMs) : axis;
  const mean = decayed.sumW > 0 ? decayed.sumWX / (decayed.sumW + PRIOR_W * 0.25) : 0;
  const rawMean = decayed.sumW > 0 ? decayed.sumWX / decayed.sumW : 0;
  const empiricalVar = decayed.sumW > 1e-6 ? Math.max(0, decayed.sumWX2 / decayed.sumW - rawMean * rawMean) : 0;
  const uncertainty = PRIOR_W / (PRIOR_W + decayed.sumW) + 0.75 * empiricalVar;
  const active = decayed.sumW >= ACTIVE_MIN_W && uncertainty <= ACTIVE_MAX_U;
  return {
    sumW: round(decayed.sumW),
    mean: round(mean),
    empiricalVar: round(empiricalVar),
    uncertainty: round(uncertainty),
    active,
  };
}

export function evalCapsule(
  capsule: Record<TasteAxis, AxisStats>,
  nowMs?: number,
): Record<TasteAxis, AxisEvaluation> {
  const out = {} as Record<TasteAxis, AxisEvaluation>;
  for (const axis of TASTE_AXES) {
    out[axis] = evalAxis(capsule[axis], nowMs ?? capsule[axis].updatedAtMs);
  }
  return out;
}

export function inferCapsule(brief: string): TasteCapsule {
  if (/互动艺术|全屏互动|按住|松手|声波|结晶|粒子|画布/.test(brief)) return "expressive";
  if (/展览|海报|杂志|画册|宣言|摄影|文章|诗集|展示页|editorial|poster|portfolio/i.test(brief)) return "editorial";
  return "utility";
}

export function detectExplicitBriefVector(brief: string): Partial<Record<TasteAxis, number>> {
  const text = brief || "";
  const explicit: Partial<Record<TasteAxis, number>> = {};
  if (/高密度|极繁|拥挤|满屏|信息密集|仪表台/.test(text) && !/不要高密度|拒绝极繁/.test(text)) {
    explicit.density = 0.85;
  } else if (/极简|留白|安静空旷|少元素/.test(text) && !/拒绝安静留白|拒绝极简|不要留白/.test(text)) {
    explicit.density = -0.8;
  }
  if (/热闹|霓虹|撞色|炽烈|狂欢|浓烈|高饱和/.test(text) && !/拒绝热闹|不要浓烈/.test(text)) {
    explicit.energy = 0.9;
  } else if (/安静|克制|沉静|静谧|柔和克制/.test(text) && !/拒绝安静|拒绝克制|拒绝冷淡克制/.test(text)) {
    explicit.energy = -0.75;
  }
  if (/粗野|冲击|硬朗|尖锐|压迫/.test(text)) explicit.tension = 0.85;
  if (/纸面|金属|木材|实体材质|触感|颗粒|光影厚度/.test(text)) explicit.materiality = 0.8;
  return explicit;
}

export function evaluateSandbox(
  explicitTargets: Partial<Record<TasteAxis, number>>,
  capsuleEvals: Record<TasteAxis, AxisEvaluation>,
): SandboxResult {
  const triggers: SandboxTrigger[] = [];
  for (const axis of TASTE_AXES) {
    const target = explicitTargets[axis];
    if (target == null) continue;
    const est = capsuleEvals[axis];
    if (est?.active && Math.abs(target - est.mean) >= SANDBOX_LINF_THRESHOLD) {
      triggers.push({ axis, from: est.mean, to: target, delta: round(Math.abs(target - est.mean), 2) });
    }
  }
  return { sandboxed: triggers.length > 0, triggers };
}

export function planBoundedSurprise(
  capsuleEvals: Record<TasteAxis, AxisEvaluation>,
  preferredAxis?: TasteAxis,
): SurpriseLeap | null {
  const activeAxes = TASTE_AXES.filter((axis) => capsuleEvals[axis]?.active);
  if (!activeAxes.length) return null;
  const sorted = [...activeAxes].sort((a, b) => capsuleEvals[b].sumW - capsuleEvals[a].sumW);
  const leapAxis = preferredAxis && capsuleEvals[preferredAxis]?.active ? preferredAxis : sorted[sorted.length - 1];
  const est = capsuleEvals[leapAxis];
  const dir = est.mean > 0.2 ? -1 : est.mean < -0.2 ? 1 : est.mean >= 0 ? -1 : 1;
  const step = Math.min(0.55, Math.max(0.35, 0.7 * Math.sqrt(Math.min(1, est.uncertainty))));
  const target = round(clamp(est.mean + dir * step, -0.95, 0.95));
  return {
    leapAxis,
    from: est.mean,
    target,
    delta: round(target - est.mean),
    lockedAxes: activeAxes.filter((axis) => axis !== leapAxis),
    inBounds: Math.abs(target) <= 0.95,
  };
}

const AXIS_PHRASES: Record<TasteAxis, { neg: string; pos: string }> = {
  density: {
    neg: "空间疏朗透气，大片安静留白托住单一重心，不为填满画面加元素",
    pos: "信息与部件高度凝练紧凑，一屏井然呈现丰富细节而不空洞",
  },
  tension: {
    neg: "比例平和舒展，结构温和过渡，不追求尖锐对抗",
    pos: "大胆拉开尺度与明暗反差，让力量感与安静区域在同一画面里相撞",
  },
  energy: {
    neg: "克制沉静、有惯性与余韵，停手后迅速归静，一个时刻只让一件事夺目",
    pos: "色彩与动势高能热烈、鲜活直接，第一眼即点燃情绪张力",
  },
  materiality: {
    neg: "干净利落的抽象平面与几何结构，去纹理化直奔结构清晰",
    pos: "让光线有明确来处、暗部有深度，细看能触到真实物理材料的颗粒、折痕或金属厚度",
  },
  cognitiveEntry: {
    neg: "入口极直白明了，零学习门槛，第一眼即可读清全部读数与状态",
    pos: "远看先是一幅能独立成立的艺术画面，走近一处克制入口才发现能亲手改变整个世界的光影与结果",
  },
};

function phraseForAxis(axis: TasteAxis, value: number) {
  if (Math.abs(value) < 0.22) return null;
  return value < 0 ? AXIS_PHRASES[axis].neg : AXIS_PHRASES[axis].pos;
}

export function compileTasteContext(
  state: TasteState,
  options: {
    brief: string;
    capsule?: TasteCapsule;
    enableSurprise?: boolean;
    surpriseStructure?: string;
    specimen?: SpecimenRef;
    nowMs?: number;
  },
) {
  const capsule = options.capsule ?? inferCapsule(options.brief);
  const nowMs = options.nowMs ?? Date.now();
  const evals = evalCapsule(state.capsules[capsule], nowMs);
  const explicit = detectExplicitBriefVector(options.brief);
  const sandbox = evaluateSandbox(explicit, evals);
  const lines: string[] = [];
  let leapPlan: SurpriseLeap | null = null;

  if (sandbox.sandboxed) {
    lines.push(
      "【当次反向委托沙盒已激活】当次委托明确要求了与历史习惯相反的气氛或密度，长期风格倾向已静默退让，请 100% 忠实兑现当次要求。",
    );
  } else {
    const activeAversions = state.aversions.filter((rule) => {
      if (rule.confirmedCount < 2) return false;
      if (!rule.conflictPattern) return true;
      try {
        return !new RegExp(rule.conflictPattern).test(options.brief);
      } catch {
        return true;
      }
    });
    if (activeAversions.length) {
      lines.push("【已确认的长期工艺边界】");
      for (const rule of activeAversions) lines.push("- " + rule.positiveReplacement);
    }

    if (options.enableSurprise) leapPlan = planBoundedSurprise(evals);
    const axisHints: string[] = [];
    for (const axis of TASTE_AXES) {
      const est = evals[axis];
      if (!est.active || explicit[axis] != null) continue;
      if (leapPlan && leapPlan.leapAxis === axis) {
        const leapPhrase =
          phraseForAxis(axis, leapPlan.target) ??
          "在保持核心气质的同时，在节奏与空间密度上做一次出人意料却克制精准的破格尝试";
        axisHints.push(`- [单维惊喜跃迁·${axis}] ${leapPhrase}`);
      } else {
        const phrase = phraseForAxis(axis, est.mean);
        if (phrase) axisHints.push("- " + phrase);
      }
    }
    if (axisHints.length) {
      lines.push("【个人审美倾向参考（当次委托要求与拒绝项始终最高优先）】");
      lines.push(...axisHints);
    }
    if (options.enableSurprise && options.surpriseStructure) {
      lines.push("【跨学科结构嫁接（仅融入构图或互动机制，不把术语写入画面）】" + options.surpriseStructure);
    }
  }

  if (options.specimen) {
    lines.push("【用户主动点选的画廊活标本（仅迁移空间结构、材质光影与克制交互关系，严禁照抄旧题材外壳）】");
    lines.push("- 标本气质：" + options.specimen.essence);
    lines.push("- 空间与操作关系：" + options.specimen.spatialRelation);
    lines.push("- 禁抄红线：" + options.specimen.doNotCopy);
  }

  if (state.recentSummaries.length) {
    lines.push("【近期已作摘要（防自抄：构图锚点、交互载体、色相明暗与主媒介刻意错开）】");
    state.recentSummaries.slice(-MAX_RECENT_SUMMARIES).forEach((summary, idx) => {
      lines.push(`${idx + 1}. ${summary}`);
    });
  }

  return { sandbox, leapPlan, explicit, evals, capsule, compiledText: lines.join("\n") };
}

export function recordAdoption(
  state: TasteState,
  options: {
    capsule: TasteCapsule;
    observedVector: Partial<Record<TasteAxis, number>>;
    sandboxed: boolean;
    nowMs?: number;
  },
): TasteState {
  const nowMs = options.nowMs ?? Date.now();
  const next: TasteState = {
    ...state,
    capsules: {
      utility: { ...state.capsules.utility },
      editorial: { ...state.capsules.editorial },
      expressive: { ...state.capsules.expressive },
    },
    aversions: state.aversions.slice(),
    recentSummaries: state.recentSummaries.slice(),
    completedCount: state.completedCount + 1,
  };
  if (options.sandboxed) return next;
  for (const axis of TASTE_AXES) {
    const val = options.observedVector[axis];
    if (typeof val === "number" && Number.isFinite(val)) {
      next.capsules[options.capsule][axis] = observeAxis(next.capsules[options.capsule][axis], val, 1.0, nowMs);
    }
  }
  return next;
}

// 确定性离线提炼 1 行脱敏结构摘要（不存原话与源码，用于防跨题套版）
export function extractOfflineSemanticSummary(html: string, category: TasteCapsule = "utility"): string {
  const hasCanvas = /<canvas\b/i.test(html);
  const hasSvg = /<svg\b/i.test(html);
  const usedVArt = Array.from(new Set(Array.from(html.matchAll(/\bVArt\.(fit|relief|spring|tone)\b/g), (m) => m[1])));
  const medium = [
    hasCanvas ? "Canvas" : null,
    hasSvg ? "SVG" : null,
    !hasCanvas && !hasSvg ? "纯DOM/CSS" : "DOM",
    usedVArt.length ? `VArt(${usedVArt.join(",")})` : null,
  ]
    .filter(Boolean)
    .join("+");

  const expandHex = (hex: string) =>
    hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
  const hexes = Array.from(
    new Set(
      Array.from(html.matchAll(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/g), (m) => expandHex(m[0].toLowerCase())),
    ),
  ).slice(0, 3);
  const lumaOf = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  };
  const bgMatch =
    html.match(/(?:body|html|:root)[^{]*\{[^}]*background(?:-color)?\s*:\s*([^;}\n]+)/i) ??
    html.match(/<body[^>]*style\s*=\s*["'][^"']*background(?:-color)?\s*:\s*([^;"']+)/i);
  const rawBgHex = bgMatch?.[1]?.match(/#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/)?.[0];
  const firstHex = rawBgHex ? expandHex(rawBgHex.toLowerCase()) : hexes[0];
  const tone = firstHex
    ? lumaOf(firstHex) < 90
      ? "深暗底"
      : lumaOf(firstHex) > 180
        ? "明亮浅底"
        : "中调彩底"
    : "混合底";

  const hasRange = /type\s*=\s*["']?range/i.test(html);
  const btnCount = (html.match(/<button\b/gi) || []).length;
  const interaction =
    hasCanvas && btnCount === 0
      ? "全屏指针直操"
      : hasRange
        ? `滑杆+${btnCount}键`
        : btnCount >= 4
          ? `多档面板(${btnCount}键)`
          : `轻控件(${btnCount}键)`;
  const layout = /display\s*:\s*grid/i.test(html)
    ? "网格分栏"
    : hasCanvas && btnCount === 0
      ? "全幅单主舞台"
      : "轴线居中层次";

  return `[${category}/${layout}] / [${interaction}] / [${tone}(${hexes.join(",") || "auto"})] / [${medium}]`;
}

export function pushRecentSummary(state: TasteState, summary: string): TasteState {
  const clean = summary.trim().slice(0, 140);
  if (!clean) return state;
  return {
    ...state,
    recentSummaries: [...state.recentSummaries.filter((item) => item !== clean), clean].slice(-MAX_RECENT_SUMMARIES),
  };
}

export function restoreTasteState(raw: unknown): TasteState | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1 || !obj.capsules || typeof obj.capsules !== "object") return undefined;
  const base = createTasteState(0);
  const caps = obj.capsules as Record<string, unknown>;
  for (const cap of ["utility", "editorial", "expressive"] as const) {
    const srcCap = caps[cap] as Record<string, unknown> | undefined;
    if (!srcCap || typeof srcCap !== "object") continue;
    for (const axis of TASTE_AXES) {
      const a = srcCap[axis] as Record<string, unknown> | undefined;
      if (
        a &&
        typeof a.sumW === "number" &&
        Number.isFinite(a.sumW) &&
        a.sumW >= 0 &&
        typeof a.sumWX === "number" &&
        Number.isFinite(a.sumWX) &&
        typeof a.sumWX2 === "number" &&
        Number.isFinite(a.sumWX2) &&
        a.sumWX2 >= 0 &&
        typeof a.updatedAtMs === "number" &&
        Number.isFinite(a.updatedAtMs)
      ) {
        base.capsules[cap][axis] = {
          sumW: a.sumW,
          sumWX: a.sumWX,
          sumWX2: a.sumWX2,
          updatedAtMs: a.updatedAtMs,
        };
      }
    }
  }
  if (Array.isArray(obj.aversions)) {
    base.aversions = obj.aversions
      .filter(
        (item): item is AversionRule =>
          !!item &&
          typeof item === "object" &&
          typeof (item as AversionRule).id === "string" &&
          typeof (item as AversionRule).positiveReplacement === "string" &&
          typeof (item as AversionRule).confirmedCount === "number",
      )
      .slice(0, 16);
  }
  if (Array.isArray(obj.recentSummaries)) {
    base.recentSummaries = obj.recentSummaries
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim().slice(0, 140))
      .slice(-MAX_RECENT_SUMMARIES);
  }
  if (typeof obj.completedCount === "number" && Number.isInteger(obj.completedCount) && obj.completedCount >= 0) {
    base.completedCount = obj.completedCount;
  }
  return base;
}
