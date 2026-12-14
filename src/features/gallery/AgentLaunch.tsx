import { ArrowLeft, ArrowUpRight, Check, History, Lightbulb, Palette, Sparkles } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { CatalogItem, DraftSlot } from "./catalog";
import { cardName, type Card } from "./DraftDeck";
import { stylePresets, type StyleId, type useTaste } from "./taste/Taste";
import artwork from "./launch-art.svg?url";
import "./agent-launch.css";

type Choice = { title: string; art: number; hint?: string; run: () => void };
type Props = {
  cards: Card[];
  items: CatalogItem[];
  chosen: Card[];
  taste: ReturnType<typeof useTaste>;
  disabled: boolean;
  typing: boolean;
  suggest: (text: string, reference?: DraftSlot) => void;
  edit: (item: CatalogItem) => void;
  importFile: () => void;
  importCode: () => void;
  importGallery: () => void;
  deck: (resume: boolean) => ReactNode;
};

const rows = [
  { name: "审美偏好", icon: Palette },
  { name: "猜你想做", icon: Sparkles },
  { name: "继续创作", icon: History },
  { name: "给我灵感", icon: Lightbulb },
];

function suggestions({ cards, items, chosen, suggest, edit }: Props): Choice[] {
  const prompt = (title: string, art: number, hint: string, reference?: Card) =>
    ({ title, art, hint, run: () => suggest(hint, reference?.key) });
  const options: Choice[] = [];
  const recent = cards.find(({draft}) => draft.reference?.source || draft.reference?.frames.length || draft.versions.length);
  const editable = items.filter(item => item.revision && item.versionKey);
  const favorite = editable.find(item => item.favorite);
  if (chosen.length > 1) {
    options.push(prompt("融合参考", 0, "融合所选参考的排版和动效，设计一个新组件"));
  } else if (chosen.length || recent) {
    const ref = chosen[0] ?? recent;
    if (ref) {
      const image = !ref.draft.versions.length && ref.draft.reference?.frames.length;
      options.push(prompt(image ? "参考图转网页" : "参考再设计", 9,
        image ? "按参考图制作可交互的响应式网页" : "保留参考的视觉风格，重新设计它的交互细节", ref));
    }
  }
  const asset = favorite ?? editable.reduce<CatalogItem | undefined>((last, next) =>
    !last || next.lastEdited > last.lastEdited ? next : last, undefined);
  if (asset && !chosen.length) {
    options.push({ title: favorite ? "微调收藏" : "微调近期作品", art: 11,
      hint: "微调「" + asset.name + "」", run: () => edit(asset) });
  }
  if (!options.length) options.push(prompt("收藏动效", 8, "给收藏按钮加上悬停动效"));
  if (options.length < 2) options.push(prompt("作品集首页", 11, "为设计作品集制作一个可以筛选项目的首页"));
  options.push(prompt("窄屏适配", 10, chosen.length ? "将所选参考适配手机窄屏，保留主要操作" : "设计一套窄屏下可折叠的导航组件"));
  return options;
}

export function AgentLaunch(props: Props) {
  const { taste, disabled, cards, typing, suggest } = props;
  const [group, setGroup] = useState(-1);
  const [selection, setSelection] = useState<StyleId[]>([]);
  const [closing, setClosing] = useState(false);
  const root = useRef<HTMLElement>(null);
  const styles = taste.styles.map(s => s.name).join(" · ");
  const recommendations = suggestions(props);
  const starters: Choice[] = [
    { title: "导入文件", art: 9, run: props.importFile },
    { title: "导入代码", art: 12, run: props.importCode },
    { title: "从画廊导入", art: 11, run: props.importGallery },
  ];
  const ideas: Choice[] = [
    { title: "日落海报", art: 13, run: () => suggest("做一张会呼吸的日落海报") },
    { title: "字体城市", art: 14, run: () => suggest("用字体排出一座城市，让字形随滚动改变天际线") },
    { title: "星轨跟随", art: 15, run: () => suggest("设计跟随鼠标的星轨，指针停下时逐渐消散") },
  ];
  const subtitles = [styles || "选择喜欢的风格", recommendations[0].hint,
    cards.length ? cardName(cards[0].draft) : "导入已有作品", "做一张会呼吸的日落海报"];
  const recent = group === 2 && cards.length > 0;
  const options: readonly Choice[] = group === 0 ? stylePresets.map(style => ({
    title: style.name, art: style.art, hint: style.instruction,
    run: () => setSelection(previous => previous.includes(style.id)
      ? previous.filter(id => id !== style.id) : [...previous, style.id]),
  })) : group === 1 ? recommendations : group === 2 ? starters : ideas;
  const focusRow = useRef<number | undefined>(undefined);
  const open = (index: number) => {
    focusRow.current = index;
    setSelection(taste.styles.map(style => style.id));
    setGroup(index);
  };
  const back = () => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) setGroup(-1);
    else setClosing(true);
  };
  useEffect(() => {
    if (typing) {
      focusRow.current = undefined;
      setClosing(false);
      setGroup(-1);
    } else if (group < 0 && focusRow.current !== undefined) {
      root.current?.querySelectorAll<HTMLButtonElement>(".launch-row")[focusRow.current]?.focus({preventScroll:true});
      focusRow.current = undefined;
    }
  }, [typing, group]);
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => {
      setGroup(-1);
      setClosing(false);
    }, 340);
    return () => clearTimeout(timer);
  }, [closing, group]);
  useEffect(() => {
    if (group < 0) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
        document.querySelector("dialog[open], .engine-board, .draft-actions, .collect-menu")) return;
      event.preventDefault();
      back();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [group]);
  const view = typing ? "typing" : group < 0 ? "list" : recent ? "drafts" : "cards";
  return <>
    <section className="agent-launch" data-view={view} data-closing={closing}
      aria-label="创作入口" ref={root} inert={typing || disabled || closing}
      style={{ "--row": group } as CSSProperties}>
      {group < 0 ? <div className="launch-rows">
        {rows.map(({name,icon: Icon}, index) =>
          <button type="button" className="launch-row" key={name} aria-label={name}
            disabled={index === 0 && !taste.profile} onClick={() => open(index)}>
            <Icon/><span className={index === 0 && styles ? "has-style" : undefined}>{name}</span>
            <span className="launch-detail">{subtitles[index]}</span><ArrowUpRight/>
          </button>)}
      </div> : <div className="launch-deck">
        <button className="launch-back" type="button" title="返回" aria-label="返回清单" onClick={back}><ArrowLeft/></button>
        {!recent && <div className="launch-items" data-styles={group === 0}>
          {options.map((option,i) => {
            const side = i - (options.length - 1) / 2;
            const pressed = group === 0 ? selection.includes(stylePresets[i].id) : undefined;
            return <div className="launch-slot" key={i} style={{ "--side":side, "--arc":side*side,
              "--delay":Math.abs(side)*28+i*10+"ms" } as CSSProperties}>
              <button type="button" className="launch-tile" aria-pressed={pressed} title={option.hint}
                onClick={() => { option.run(); if (group !== 0) setGroup(-1); }}>
                <svg className="launch-art" aria-hidden="true" preserveAspectRatio="xMidYMid slice"
                  viewBox={`${option.art % 4 * 120} ${Math.floor(option.art / 4) * 60} 120 60`}>
                  <image href={artwork} width="480" height="240" />
                </svg>
                <span>{option.title}{group !== 0 && <ArrowUpRight/>}</span>
                {pressed && <i><Check/></i>}
              </button>
            </div>;
          })}
        </div>}
        {group === 0 && <button className="launch-done" type="button" disabled={taste.saving}
          title="完成" aria-label="完成" onClick={async () => {
            if (taste.profile && await taste.save({...taste.profile,styles:selection})) back();
          }}><Check/></button>}
      </div>}
    </section>
    {props.deck(recent && !typing)}
  </>;
}
