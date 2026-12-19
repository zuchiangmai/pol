import type { PlazaWork } from "../model.ts";

export function geometry(width: number) {
  const gap = width < 650 ? 10 : 16;
  const columns = Math.max(2, Math.min(7, Math.round((width + gap) / 272)));
  return { gap, columns, size: (width + gap) / columns - gap, batch: width < 650 ? 24 : 48 };
}

interface Tile {
  readonly work: PlazaWork;
  readonly top: number;
  readonly left: number;
  readonly media: number;
  readonly bottom: number;
}

export function arrange(items: readonly PlazaWork[], width: number, limit: number) {
  const { gap, columns, size } = geometry(width);
  const ends = Array<number>(columns).fill(0);
  const tiles: Tile[] = [];
  let tallest = 0;
  for (const work of items.slice(0, limit)) {
    const top = Math.min(...ends);
    const col = ends.indexOf(top);
    const cover = work.cover;
    const reading = work.kind === "recap" || work.kind === "article";
    const ratio = cover?.w && cover.h ? cover.w / cover.h : work.kind === "video" ? 16 / 9 : reading ? 1.6 : 1;
    const media = reading ? (cover ? Math.round(size * 0.55) : 0) : Math.round(size / Math.max(0.5, Math.min(2.3, ratio)));
    const height = media + (reading ? Math.max(224, Math.min(276, Math.round(size * 0.6 + 110))) : 0);
    const bottom = top + height;
    tallest = Math.max(tallest, height);
    tiles.push({ work, top, bottom, media, left: col * (size + gap) });
    ends[col] = bottom + gap;
  }
  return { tiles, size, tallest, height: Math.max(0, Math.max(...ends) - gap), shortest: Math.min(...ends) };
}

export function nearby(grid: ReturnType<typeof arrange>, top: number, height: number, focused: string) {
  const { tiles, tallest } = grid;
  const start = top - height * 0.55;
  const end = top + height * 2;
  let lo = 0;
  let hi = tiles.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((tiles[mid]?.top ?? 0) < start - tallest) lo = mid + 1;
    else hi = mid;
  }
  const visible: Tile[] = [];
  for (let i = lo; i < tiles.length; i++) {
    const tile = tiles[i];
    if (!tile || tile.top > end) break;
    if (tile.bottom >= start) visible.push(tile);
  }
  if (focused && !visible.some((tile) => tile.work.id === focused)) {
    const tile = tiles.find((tile) => tile.work.id === focused);
    if (tile) visible.splice(tile.top < start ? 0 : visible.length, 0, tile);
  }
  return visible;
}
