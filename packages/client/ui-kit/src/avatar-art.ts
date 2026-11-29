import { Avatar, Style } from "@dicebear/core";
import notionists from "./avatars/notionists.json?raw";

/** An avatar on a card: DiceBear's style and seed, or an uploaded picture by its hash. */
export type AvatarChoice = { readonly style: string; readonly seed: string } | { readonly file: { readonly hash: string } };

const STYLES: Record<string, { def: string; bg: string[] }> = {
  notionists: { def: notionists, bg: ["dbe7f1", "f3dccf", "e3ecd9", "efe6cf", "e6dff0", "d9ecea"] },
};
export const DEFAULT_STYLE = "notionists";

const parsed = new Map<string, Style<unknown>>();
function styleOf(name: string) {
  const style = Object.hasOwn(STYLES, name) ? STYLES[name] : undefined;
  if (!style) throw new Error(`avatar style not allowed: ${name}`);
  if (!parsed.has(name)) parsed.set(name, new Style(JSON.parse(style.def)));
  return parsed.get(name) as Style<unknown>;
}

export function avatarColor(seed: string, style = DEFAULT_STYLE): string {
  const bg = STYLES[style]?.bg || (STYLES[DEFAULT_STYLE]?.bg ?? []);
  let h = 0x811c9dc5;
  for (const c of seed) h = Math.imul(h ^ (c.codePointAt(0) as number), 0x01000193) >>> 0;
  return `#${bg[h % bg.length]}`;
}

export function avatarSvg(style: string, seed: string): string {
  return new Avatar(styleOf(style), { seed, backgroundColor: [avatarColor(seed, style).slice(1)] }).toString();
}

export function avatarSrc(avatar: AvatarChoice | undefined, owner: string, fileUrl: (hash: string) => string): string {
  if (avatar && "file" in avatar) return fileUrl(avatar.file.hash);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(avatarSvg(avatar?.style || DEFAULT_STYLE, avatar?.seed || owner))}`;
}

const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export function randomSeeds(n: number): string[] {
  const out = new Set<string>();
  while (out.size < n) {
    const bytes = crypto.getRandomValues(new Uint8Array(10));
    out.add(Array.from(bytes, (b) => ALNUM[b % ALNUM.length]).join(""));
  }
  return [...out];
}
