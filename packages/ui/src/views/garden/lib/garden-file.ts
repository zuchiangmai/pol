/* 园地文件（设计稿第三部分 5.5、7、11.6）：一份草稿 ↔ 一个双击就能离线打开的 .html。纯函数，Node 里也跑得了（运营脚本 #220 用同一个 exportHtml）。
   页面是 lib/garden-html.js 画的那套，样式、图片都在文件里；源数据放在 #garden-source 里，JSON.stringify 之后把 < 换成 \u003c，
   正文里的 </script> 就关不掉它（和 server/sites.py 一样）。导入只把 #garden-source 当数据读，不执行、不插入文件里的任何 HTML。
   源数据是草稿本身（名片、名字介绍、页面、主题原样，不在这里列名片的格子），加上代写标记和图片：{ format, v: 2, …草稿, meta: { ghost? }, files: { 指纹: data: 地址 } }。
   读回来经 lib/garden-import.js 的 fromSource 洗每一块、再经 toDraftV2 迁成草稿，和以前导出的 JSON 源文件走同一条路 */

import { domain } from "../../../v02/lib/i18n.js";
import { type DraftV2, type Now, toDraftV2 } from "./draft-core.ts";
import { escHtml as esc, isHex64 } from "./garden.js";
import { crumbsHtml, pageHtml, styleAttrs } from "./garden-html.js";
import { fromSource, isSource, SOURCE } from "./garden-import.js";
import { dataUrlBytes, sha256Hex } from "./site.js";

const t = domain("os");

/** 超过这么大，导出前提示「文件较大」 */
export const BIG = 50 * 1024 * 1024;
/** 认得的最新的源数据版本；比它新的提示先更新 */
const V = 2;
export type Problem = "not-garden" | "too-new" | "broken";
export type Imported = { draft: DraftV2; files: Map<string, Blob> };

type Block = { type: string; props?: Record<string, unknown> };

async function dataUrl(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${blob.type || "application/octet-stream"};base64,${btoa(bin)}`;
}

/** 草稿 + 它用到的文件（指纹 → 内容）→ 一个 .html。导出草稿还是已发布版由调用的人拼好草稿再传 */
/* proofs：证明块里画什么（编辑器里看到的那一份，index.js 的 proofPreview）；不给就画成没有记录 */
export async function exportHtml(draft: DraftV2, files: Map<string, Blob>, { css = "", proofs }: { css?: string; proofs?: unknown } = {}): Promise<Blob> {
  const urls: Record<string, string> = {};
  for (const [hash, blob] of files) urls[hash] = await dataUrl(blob);
  const { rev, pubRev, based, meta, ...rest } = draft;
  const source = { ...rest, format: SOURCE, v: V, meta: meta.ghost ? { ghost: true } : {}, files: urls };
  const data = JSON.stringify(source).replace(/</g, "\\u003c");
  const href = (p: string) => `#p-${p}`;
  const img = (hash: string) => urls[hash] || "";
  const order = [draft.root, ...Object.keys(draft.pages).filter((p) => p !== draft.root)];
  const title = draft.pages[draft.root].title || draft.profile.name;
  const visible = { ...draft, name: t("园地", { $ctx: "应用名：园地，一个人的网站" }), profile: { name: "", bio: "" }, proofs };
  const html =
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${css}</style></head>` +
    `<body class="dr-read-frame"${styleAttrs(draft.style)}><div class="dr-read">` +
    order
      .map((p) => `<section id="p-${esc(p)}" class="dr-article">${crumbsHtml(visible, p, href)}${pageHtml(visible, p, { href, img })}</section>`)
      .join('<hr class="dr-page-break">') +
    `</div><script type="application/json" id="garden-source">${data}</script></body></html>`;
  return new Blob([html], { type: "text/html" });
}

/* 文件里的源数据：.html 里 #garden-source 那一段的字（不交给浏览器去解析整页），.json 整个就是 */
function sourceText(text: string) {
  if (/^\s*[{[]/.test(text)) return text;
  return /<script\b[^>]*\bid=["']?garden-source["']?[^>]*>([\s\S]*?)<\/script>/i.exec(text)?.[1] ?? null;
}

/** 一个 .html（新的）或 .json（以前的源文件）→ 草稿和它的文件。图片按内容重算指纹，对不上的丢掉，用它的那几块也去掉。
    now 是现在的身份资料和名片：只有页面的旧源文件（v1）迁过来时用 */
export async function importFile(file: Blob, now: Now = {}): Promise<Imported | { problem: Problem }> {
  const text = sourceText(await file.text());
  if (text == null) return { problem: "not-garden" };
  let src: Record<string, unknown>;
  try {
    src = JSON.parse(text);
  } catch {
    return { problem: "broken" };
  }
  if (!isSource(src)) return { problem: "not-garden" };
  if (typeof src.v === "number" && src.v > V) return { problem: "too-new" };

  const files = new Map<string, Blob>(),
    bad = new Set<string>();
  for (const [hash, url] of Object.entries(src.files && typeof src.files === "object" ? src.files : {})) {
    const got = isHex64(hash) ? dataUrlBytes(url) : null;
    if (got && (await sha256Hex(got.bytes)) === hash) files.set(hash, new Blob([got.bytes], { type: got.mime }));
    else bad.add(hash);
  }
  let clean: Record<string, unknown>;
  try {
    clean = fromSource(src);
  } catch {
    return { problem: "broken" };
  }
  const meta = src.meta && typeof src.meta === "object" ? (src.meta as Record<string, unknown>) : {};
  const draft = toDraftV2({ ...clean, meta: { ghost: meta.ghost } }, now);
  if (!draft) return { problem: "broken" };
  if (!bad.size) return { draft, files };
  const ok = (b: Block) => !bad.has(String(b.props?.media));
  const pages = Object.fromEntries(Object.entries(draft.pages).map(([id, p]) => [id, { ...p, blocks: (p.blocks as Block[]).filter(ok) }]));
  const { cover, ...style } = draft.style as { cover?: Block["props"] };
  return { draft: { ...draft, pages, style: cover && bad.has(String(cover.media)) ? style : draft.style }, files };
}
