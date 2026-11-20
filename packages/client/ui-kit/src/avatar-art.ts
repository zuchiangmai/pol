/* 头像（设计稿第三部分 2.6）：DiceBear 按风格和种子在浏览器里画一张 SVG，同一个种子永远同一张。浏览器、公开页、广场共用（经 card-core 的 avatarOf）。
   不调用 DiceBear 的在线接口：库（@dicebear/core）版本锁死，风格定义文件复制在 avatars/（@dicebear/styles 10.6.0，CC0，作者 Zoish）。
   升级库或换风格文件，大家的头像会集体「变脸」，当成一次视觉改动来做：test/avatar.test.ts 的快照会先报出来。
   风格白名单 v1 只有 notionists（名片的 CardBody、服务器的 card_ok 也只收它）。
   底色：每种风格配一组浅色（城邦底色的大理石、爱琴海、陶土、橄榄……调浅；Notionists 是黑线画，亮暗模式都用浅色），
   按种子挑一个画进 SVG 里，<img>、广场、导出的离线页里都一样 */
import { Avatar, Style } from "@dicebear/core";
import notionists from "./avatars/notionists.json?raw";

// What a card says of its avatar, as far as drawing it goes: the card's own schema is V0.2's card-core
// (packages/ui src/v02/lib/card-core.ts `Avatar`), which the views keep; the widgets do not import the views.
/** An avatar on a card: DiceBear's style and seed, or an uploaded picture by its hash. */
export type AvatarChoice = { readonly style: string; readonly seed: string } | { readonly file: { readonly hash: string } };

/* 白名单里每种风格：定义文件（第一次用到时才解析）、底色的取色范围 */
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

/* 底色：按种子从这种风格的那组颜色里挑一个（FNV-1a，和种子一起定死，不存），回 #rrggbb */
export function avatarColor(seed: string, style = DEFAULT_STYLE): string {
  const bg = STYLES[style]?.bg || (STYLES[DEFAULT_STYLE]?.bg ?? []);
  let h = 0x811c9dc5;
  for (const c of seed) h = Math.imul(h ^ (c.codePointAt(0) as number), 0x01000193) >>> 0;
  return `#${bg[h % bg.length]}`;
}

/* 一张头像的 SVG，铺着按种子挑的底色 */
export function avatarSvg(style: string, seed: string): string {
  return new Avatar(styleOf(style), { seed, backgroundColor: [avatarColor(seed, style).slice(1)] }).toString();
}

/* 名片上的头像给 <img> 的地址：上传的照片按指纹取（fileUrl）；选了 DiceBear 的按记下的种子画；没选过的用身份号当种子画默认的小人 */
export function avatarSrc(avatar: AvatarChoice | undefined, owner: string, fileUrl: (hash: string) => string): string {
  if (avatar && "file" in avatar) return fileUrl(avatar.file.hash);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(avatarSvg(avatar?.style || DEFAULT_STYLE, avatar?.seed || owner))}`;
}

/* 「换一批」：n 个随机种子，字母数字 10 位（名片收 ≤ 32 位） */
const ALNUM = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export function randomSeeds(n: number): string[] {
  const out = new Set<string>();
  while (out.size < n) {
    const bytes = crypto.getRandomValues(new Uint8Array(10));
    out.add(Array.from(bytes, (b) => ALNUM[b % ALNUM.length]).join(""));
  }
  return [...out];
}
