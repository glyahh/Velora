// Read the actual gallery slot once, then move a single crop over it. The
// image compensates for the crop's aspect ratio so the painting never stretches.
export function arrival(art, smooth) {
  const rect = art.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const viewport = art.closest(".gallery-scroll").getBoundingClientRect();
  const inView = rect.top >= viewport.top && rect.bottom <= viewport.bottom &&
    rect.left >= viewport.left && rect.right <= viewport.right;
  const width = innerWidth, height = innerHeight;
  const targetX = rect.x + (rect.width - width) / 2;
  const targetY = rect.y + (rect.height - height) / 2;
  const cover = art.parentElement;
  const style = getComputedStyle(cover);
  const radius = Math.max(0, parseFloat(style.borderTopLeftRadius) - cover.clientLeft);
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
  // The original stays in layout. Reveal it only when the two crops coincide.
  if (inView) art.style.visibility = "hidden";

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
    dispose() {
      art.style.visibility = "";
      wall.remove();
    },
  };
}
