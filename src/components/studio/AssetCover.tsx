import { reportFailure } from "./StudioNotice";
import { itemCover } from "@/features/gallery/catalog";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useState } from "react";
import { AssetSpecimenCover } from "@/components/studio/AssetSpecimenCover";
import type { CatalogItem } from "@/features/gallery/catalog";
import { loadCover } from "@/features/gallery/preview";
import { cn } from "@/lib/utils";

interface AssetCoverProps {
  item: CatalogItem;
  displayName: string;
  index: number;
  large?: boolean;
  canLoad: boolean;
}

// One observer for all grid slots. The scroll container clips intersections
// even when the prepainted gallery sits behind the opaque home page.
const listeners = new WeakMap<Element, (visible: boolean) => void>();
const viewport = new IntersectionObserver(entries => {
  for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting);
});

export function AssetCover(props: AssetCoverProps) {
  if (props.large) return <LoadedCover {...props} />;
  return <GalleryCover {...props} />;
}

function GalleryCover(props: AssetCoverProps) {
  const [visible, setVisible] = useState(false);
  const observe = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    listeners.set(node, setVisible);
    viewport.observe(node);
    return () => {
      viewport.unobserve(node);
      listeners.delete(node);
    };
  }, []);
  return <div ref={observe} className="size-full">{visible && <LoadedCover {...props} />}</div>;
}

const waiting = new Set<() => void>();
let reading = 0;
function pump() {
  while (reading < 4 && waiting.size) {
    const next = waiting.values().next().value!;
    waiting.delete(next);
    next();
  }
}

function LoadedCover({ item, displayName, index, large = false, canLoad }: AssetCoverProps) {
  const reduced = useReducedMotion();
  const versionKey = item.hasCover ? item.revision : canLoad && !item.cover ? item.versionKey : null;
  const [cover, setCover] = useState<{ versionKey: string; url: string } | null>(null);

  useEffect(() => {
    if (!versionKey) return;
    let active = true;
    const read = () => {
      reading++;
      const request = item.hasCover ? itemCover(item, large) : loadCover(item.id, versionKey);
      void request.then(url => {
        if (active && url) setCover({ versionKey, url });
      }).catch(error => { if (active) reportFailure("读取失败", error); }).finally(() => {
        reading--;
        pump();
      });
    };
    waiting.add(read);
    pump();
    return () => {
      active = false;
      waiting.delete(read);
    };
  }, [item.id, large, versionKey, item.hasCover]);

  if (item.cover)
    return (
      <div className={cn("asset-real-cover", large && "is-large")}>
        <img src={item.cover} alt={displayName} draggable={false} />
      </div>
    );
  if (cover && cover.versionKey === versionKey) {
    return (
      <div className={cn("asset-real-cover", large && "is-large")}>
        <motion.img
          src={cover.url}
          alt={displayName}
          draggable={false}
          initial={reduced ? false : { opacity: 0, scale: 1.02 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
        />
      </div>
    );
  }

  return <AssetSpecimenCover item={{ ...item, name: displayName }} index={index} large={large} />;
}
