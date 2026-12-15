export function arrival(art, smooth) {
  // Read layout only on arrival and resize, never during a normal frame.
  let rect, width, height, targetX, targetY, radius, inView;
  function resize() {
    rect = art.getBoundingClientRect();
    const viewport = art.closest(".gallery-scroll")?.getBoundingClientRect();
    inView = viewport && rect.width && rect.height &&
      rect.top >= viewport.top && rect.bottom <= viewport.bottom &&
      rect.left >= viewport.left && rect.right <= viewport.right;
    width = innerWidth;
    height = innerHeight;
    targetX = rect.x + (rect.width - width) / 2;
    targetY = rect.y + (rect.height - height) / 2;
    const cover = art.parentElement;
    radius = cover ? Math.max(0, parseFloat(getComputedStyle(cover).borderTopLeftRadius) - cover.clientLeft) : 0;
    art.style.visibility = inView ? "hidden" : "";
  }
  resize();
  if (!rect.width || !rect.height) return;
  const aspect = art.naturalWidth / art.naturalHeight;
  const wall = document.createElement("div");
  wall.setAttribute("aria-hidden", "true");
  wall.className = "portal-arrival";
  const tile = document.createElement("div");
  tile.className = "portal-print";
  const picture = art.cloneNode();
  tile.append(picture);
  wall.append(tile);
  document.body.append(wall);

  function land(s) {
    const pull = smooth((s - 1.07) / 0.60);
    const align = smooth((s - 1.28) / 0.39);
    const fill = 1.022 + 0.18 * (1 - smooth((s - 0.5) / 0.56));
    if (!inView) {
      // Show the artwork without pulling the gallery away from its first row.
      const scale = fill * (1 - 0.02 * pull);
      tile.style.transform = `scale(${scale})`;
      picture.style.transform = `scale(${Math.max(1, height * aspect / width)},${Math.max(1, width / (height * aspect))})`;
      wall.style.opacity = 1 - smooth((s - 1.17) / 0.55);
      return;
    }
    const w = (width * fill) ** (1 - pull) * rect.width ** pull;
    const h = (height * fill) ** (1 - pull) * rect.height ** pull;
    tile.style.transform = `translate3d(${targetX * align}px,${targetY * align}px,0) scale(${w / width},${h / height})`;
    picture.style.transform = `scale(${Math.max(1, h * aspect / w)},${Math.max(1, w / (h * aspect))})`;
    // Percentage radii resolve in the unscaled box, then scale with the crop.
    tile.style.borderRadius = `${100 * radius * align / w}% / ${100 * radius * align / h}%`;
    wall.style.setProperty("--backdrop", 1 - smooth((s - 1.29) / 0.36));
    if (pull === 1) art.style.visibility = "";
    tile.style.opacity = 1 - smooth((s - 1.67) / 0.105);
  }
  return {
    land,
    resize() {
      resize();
      wall.style.removeProperty("--backdrop");
      wall.style.opacity = "";
      tile.style.borderRadius = "";
      tile.style.opacity = "";
    },
    dispose() {
      art.style.visibility = "";
      wall.remove();
    },
  };
}
