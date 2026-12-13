import { useLayoutEffect, useRef, type CSSProperties } from "react";
import { drawPaper, drawScene, height, width } from "./artwork";
import "./samples.css";

export const axes = [
  { name: "动效节奏", low: "利落短促", high: "舒缓从容" },
  { name: "缓动曲线", low: "匀速移动", high: "平滑起落" },
  { name: "运动幅度", low: "小幅变化", high: "大幅变化" },
  { name: "色彩饱和度", low: "低饱和", high: "鲜明色彩" },
  { name: "明暗反差", low: "柔和反差", high: "鲜明反差" },
  { name: "构图重心", low: "居中构图", high: "偏心构图" },
  { name: "线条粗细", low: "精细线条", high: "粗重线条" },
  { name: "边角形状", low: "硬朗转角", high: "圆润转角" },
  { name: "表面质感", low: "光洁表面", high: "纸面颗粒" },
  { name: "细节密度", low: "疏朗细节", high: "密集细节" },
] as const;

interface SampleProps {
  axis: number;
  scene: number;
  positive: boolean;
  replay: number;
}

function ArtLayer({ axis, scene, positive }: Omit<SampleProps, "replay">) {
  const ref = useRef<HTMLCanvasElement>(null);
  const moves = axis < 3;
  const timing = moves ? {
    ...(scene === 1 || scene === 4 ? { "--sample-x": "0%", "--sample-y": "calc(-1 * var(--sample-travel))" } : {}),
    "--sample-duration": axis === 0 ? (positive ? "1700ms" : "620ms") : "1200ms",
    "--sample-easing": axis === 1 && !positive ? "linear" : "cubic-bezier(.62, 0, .24, 1)",
    "--sample-travel": axis === 2 ? (positive ? "-19%" : "-5%") : "-13%",
  } as CSSProperties : undefined;

  useLayoutEffect(() => {
    const context = ref.current?.getContext("2d");
    if (context) drawScene(context, axis, scene, positive);
  }, [axis, scene, positive]);

  return (
    <canvas ref={ref} width={width * 2} height={height * 2}
      className={moves ? "taste-sample-mover" : undefined} style={timing} />
  );
}

export function Sample({ axis, scene, positive, replay }: SampleProps) {
  const ref = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const context = ref.current?.getContext("2d");
    if (context) drawPaper(context, scene, axis === 9 && positive);
  }, [axis, scene, positive]);

  return (
    <span className="taste-sample-art" data-studio-content="artwork"
      data-manual-replay={replay > 0 || undefined} aria-hidden="true">
      <canvas ref={ref} width={width * 2} height={height * 2} />
      <ArtLayer key={`${axis}:${scene}:${replay}`} axis={axis} scene={scene} positive={positive} />
    </span>
  );
}
