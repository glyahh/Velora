import { ArrowRight, Search, Trash2, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { CoverZoom } from "./PreviewWorkbench";
import { GlyphBackground } from "@/components/ui/backgrounds-glyph";
import { mount, type PortalStartup } from "./portal/controller";
import { mountain, sky } from "./portal/artwork";
import "./portal/home.css";

export type { PortalStartup } from "./portal/controller";

export type HomeEntry = "preparing" | "launch" | "home";
export type Passage = "in" | "out" | null;


export const sampleArtwork = {
  get available() { return Boolean(mountain); },
  name: "落基山脉 · 兰德峰",
  kind: "示例素材",
  tags: ["山景", "风景", "油画"],
  technology: [] as string[],
  lastEdited: "",
  rating: null,
};

export function ArtworkDetails({ dismiss }: { dismiss: () => void }) {
  return (
    <aside className="workbench" aria-label="素材预览">
      <div className="workbench-title-row">
        <h2 className="workbench-title-text">{sampleArtwork.name}</h2>
        <div className="workbench-title-tools">
          <button type="button" className="workbench-edit-btn" aria-label="关闭详情" onClick={dismiss}>
            <X size={17} />
          </button>
        </div>
      </div>
      <div className="workbench-subtitle">{sampleArtwork.kind}</div>
      <div className="workbench-stage-wrap">
        <div className="workbench-stage">
          <div className="workbench-frame-wrap">
            <CoverZoom>
              <div className="asset-real-cover">
                <img src={mountain} alt={sampleArtwork.name} />
              </div>
            </CoverZoom>
          </div>
        </div>
      </div>
      <div className="workbench-body">
        <div className="workbench-chips">
          {sampleArtwork.tags.map(tag => <span className="studio-chip" key={tag}>{tag}</span>)}
        </div>
      </div>
    </aside>
  );
}

export function DefaultArtwork({ list, remove, preview, style }: {
  style?: React.CSSProperties;
  list: boolean;
  remove: () => void;
  preview: () => void;
}) {
  return (
    <li className="default-art" style={style}>
      <div className={list ? "asset-card is-list" : "asset-card"} onClick={preview}>
        <button
          type="button"
          className="asset-card-media default-cover"
          aria-label={`查看${sampleArtwork.name}`}
        >
          <img src={mountain} alt={sampleArtwork.name} />
        </button>
        <div className="asset-card-meta">
          <div className="asset-card-text">
            <h3>{sampleArtwork.name}</h3>
            <p>{sampleArtwork.kind}</p>
          </div>
          <div className="asset-card-right">
            <button type="button" title="删除默认作品" aria-label="删除默认作品" onClick={event => { event.stopPropagation(); remove(); }}>
              <Trash2 />
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

export function StudioHome({
  entry,
  inactive,
  passage,
  onEnter,
  onDone,
  onStartup,
}: {
  entry: HomeEntry;
  inactive: boolean;
  passage: Passage;
  onEnter: (value: string) => void;
  onDone: () => void;
  onStartup?: (phase: PortalStartup) => void;
}) {
  const host = useRef<HTMLElement>(null);
  const renderer = useRef<ReturnType<typeof mount> | null>(null);
  useLayoutEffect(() => {
    const scene = mount(host.current!, onStartup);
    renderer.current = scene;
    return () => scene.dispose();
  }, []);
  useLayoutEffect(() => {
    renderer.current?.transition(passage, onDone);
  }, [inactive, passage, onDone]);
  useLayoutEffect(() => {
    if (entry !== "preparing") renderer.current?.warm();
  }, [entry]);
  return (
    <section
      ref={host}
      className="studio-home"
      data-entry={entry}
      aria-label="欢迎页"
      data-inactive={inactive || undefined}
      inert={inactive || passage !== null}
      aria-hidden={inactive || passage !== null}
    >
      {mountain && <link rel="preload" as="image" href={mountain} />}
      <h1 className="sr-only">Velora</h1>
      <div className="portal-film" aria-hidden="true">
        <img className="portal-sky" src={sky} alt="" />
      </div>
      <GlyphBackground
        playback={inactive ? "inactive" : passage ? "still" : "live"}
        className="studio-home-canvas"
        glowColor="#90acca"
        shapeColor="#b85648"
        fontSize={11}
        rest={0.035}
        haze={0.12}
        hoverInk={0.46}
      >
        <form
          className="portal-search"
          onSubmit={(event) => {
            event.preventDefault();
            onEnter(
              String(
                new FormData(event.currentTarget).get("query") ?? "",
              ).trim(),
            );
          }}
        >
          <Search size={17} aria-hidden="true" />
          <input
            name="query"
            type="search"
            aria-label="搜索素材"
            autoComplete="off"
          />
          <button type="submit" data-enter-gallery="true" aria-label="进入">
            <ArrowRight size={22} />
          </button>
        </form>
      </GlyphBackground>
    </section>
  );
}
