import { reportFailure } from "./StudioNotice";
import { itemCover } from "@/features/gallery/catalog";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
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
  onPresented?: () => void;
  onFade?: (fade: Animation) => void;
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

function LoadedCover({ item, displayName, index, large = false, canLoad, onPresented, onFade }: AssetCoverProps) {
  const reduced = useReducedMotion();
  const versionKey = item.hasCover ? item.revision : canLoad && !item.cover ? item.versionKey : null;
  const [cover, setCover] = useState<{ id: string; versionKey: string; hasCover?: boolean; url: string | null } | null>(null);
  const [shown, setShown] = useState<{ url: string; label: string }>();

  useEffect(() => {
    if (!versionKey) return;
    let active = true;
    const read = () => {
      reading++;
      const request = item.hasCover ? itemCover(item, large) : loadCover(item.id, versionKey);
      void request.catch(error => {
        if (active) reportFailure("读取失败", error);
        return null;
      }).then(url => {
        if (active) setCover({ id: item.id, versionKey, hasCover: item.hasCover, url });
      }).finally(() => {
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

  const resolved = cover?.id === item.id && cover.versionKey === versionKey && cover.hasCover === item.hasCover;
  const url = item.cover ?? (resolved ? cover.url : null);
  const retaining = large && shown && (url ? url !== shown.url : versionKey && !resolved);
  useLayoutEffect(() => {
    if (!retaining) onPresented?.();
  }, [retaining, onPresented]);
  if (large && (url || retaining)) {
    const incoming = url && url !== shown?.url ? { url, label: displayName } : null;
    return (
      <div className="asset-real-cover is-large" aria-busy={!url || !!incoming}>
        {[shown, incoming].map(image => image && (
          <img key={image.url} src={image.url} draggable={false}
            alt={image.url === url ? displayName : image.label}
            onLoad={async event => {
              const node = event.currentTarget;
              if (shown && !reduced) {
                const fade = node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: "ease-out" });
                onFade?.(fade);
                await fade.finished.catch(() => {});
              }
              if (node.isConnected) setShown(image);
            }}
          />
        ))}
      </div>
    );
  }
  if (item.cover)
    return (
      <div className={cn("asset-real-cover", large && "is-large")}>
        <img src={item.cover} alt={displayName} draggable={false} />
      </div>
    );
  if (resolved && cover.url) {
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
