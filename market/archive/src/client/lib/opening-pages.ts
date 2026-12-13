import { PREVIEW_PAGES } from "../../model.ts";
import type { Deck } from "./deck.ts";

export interface OpeningPage {
  readonly src: string;
  readonly w: number;
  readonly h: number;
}

const STORE = "pol-archive-opening-v1";
const SIDE = 1280;
const MAX_BYTES = 1_500_000;
const MAX_DECKS = 16;
const READ_MS = 120;

function key(cid: string): string {
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(cid)) return "";
  return new URL(`/.pol/archive/opening/v1/${cid}`, location.origin).href;
}

function raster(page: OpeningPage): boolean {
  if (!page || Object.keys(page).length !== 3 || typeof page.src !== "string") return false;
  if (![page.w, page.h].every((n) => Number.isInteger(n) && n > 0 && n <= SIDE)) return false;
  const match = /^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(page.src);
  const encoded = match?.[2];
  if (!encoded || encoded.length % 4) return false;
  const header = atob(encoded.slice(0, 16));
  if (match?.[1] === "webp") return header.startsWith("RIFF") && header.slice(8) === "WEBP";
  if (match?.[1] === "png") return header.startsWith("\x89PNG\r\n\x1a\n");
  return header.startsWith("\xff\xd8\xff");
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.readAsDataURL(blob);
  });
}

async function load(cid: string): Promise<readonly OpeningPage[]> {
  const url = key(cid);
  if (!url) return [];
  const cache = await caches.open(STORE);
  const hit = await cache.match(url);
  if (!hit?.ok) return [];
  const body = await hit.blob();
  if (body.size > MAX_BYTES) return [];
  const pages: unknown = JSON.parse(await body.text());
  return Array.isArray(pages) && pages.length <= PREVIEW_PAGES && pages.every(raster) ? pages : [];
}

export function openingPages() {
  async function read(cid: string): Promise<readonly OpeningPage[]> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<OpeningPage[]>((resolve) => {
        timer = setTimeout(() => resolve([]), READ_MS);
      });
      return await Promise.race([load(cid), timeout]);
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  async function save(cid: string, deck: Deck): Promise<void> {
    try {
      const url = key(cid);
      if (!url || deck.kind !== "pptx") return;
      const cache = await caches.open(STORE);
      const pages: OpeningPage[] = [];
      let bytes = 2;
      for (let i = 0; i < Math.min(deck.count, PREVIEW_PAGES); i++) {
        const blob = await deck.cover(SIDE, i).catch(() => null);
        if (!blob?.size || bytes + 4 * Math.ceil(blob.size / 3) > MAX_BYTES || !/^image\/(webp|png|jpeg)$/.test(blob.type)) break;
        const ratio = deck.ratio(i);
        const w = Math.round(SIDE / Math.max(1, ratio));
        const h = Math.round(SIDE * Math.min(1, ratio));
        const page = { src: await dataUrl(blob), w, h };
        bytes += JSON.stringify(page).length + (i ? 1 : 0);
        if (bytes > MAX_BYTES || !raster(page)) break;
        pages.push(page);
      }
      if (!pages.length) return;
      await cache.put(url, new Response(JSON.stringify(pages), { headers: { "content-type": "application/json" } }));
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, -MAX_DECKS).map((old) => cache.delete(old)));
    } catch {}
  }

  return { read, save };
}
