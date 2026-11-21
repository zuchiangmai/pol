/* pdf.js 渲染时按需要的几类文件：中文等 CID 字体的映射表（cmaps）、PDF 没嵌入时用的标准字体、
   扫描件常用的 JBIG2 / JPEG 2000 图片解码器（wasm）。少了它们，字体没嵌进去的中文报告和扫描件会渲染成空白，识别不出东西。
   pdf.js 只认「目录 + 文件名」，而 Vite 打包后文件名带哈希：所以用 import.meta.glob 列出每个文件的地址，
   交给 pdf.js 一个自己的取文件工厂（BinaryDataFactory）。worker 要哪个文件就来主线程要，这里按名字找地址再取。
   这些文件只在真的用到时才下载（glob 不急着加载）；no-inline：小文件也单独放，不变成 data: 地址（以后加了 connect-src 也取得到）。 */

type Url = () => Promise<string>;
const strip = (all: Record<string, Url>) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k.slice(k.lastIndexOf("/") + 1), v]));

const FILES: Record<"cMapUrl" | "standardFontDataUrl" | "wasmUrl", Record<string, Url>> = {
  cMapUrl: strip(
    import.meta.glob<string>("../../../../../node_modules/pdfjs-dist/cmaps/*.bcmap", { query: "?url&no-inline", import: "default" }),
  ),
  standardFontDataUrl: strip(
    import.meta.glob<string>(
      ["../../../../../node_modules/pdfjs-dist/standard_fonts/*.pfb", "../../../../../node_modules/pdfjs-dist/standard_fonts/*.ttf"],
      {
        query: "?url&no-inline",
        import: "default",
      },
    ),
  ),
  /* 只要两个图片解码器：pdf.js 的纯 JS 后备是直接 import 一个地址，走不了这里，现代浏览器都有 WebAssembly；
     色彩管理（qcms）在 useWorkerFetch 为 false 时自己关掉，也不用 */
  wasmUrl: strip(
    import.meta.glob<string>(
      ["../../../../../node_modules/pdfjs-dist/wasm/jbig2.wasm", "../../../../../node_modules/pdfjs-dist/wasm/openjpeg.wasm"],
      {
        query: "?url&no-inline",
        import: "default",
      },
    ),
  ),
};

/** 给 getDocument 的 BinaryDataFactory：构造参数 pdf.js 会传，这里用不到 */
export class PdfAssets {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = FILES[kind as keyof typeof FILES]?.[filename];
    if (!url) throw new Error(`pdf asset not bundled: ${kind}/${filename}`);
    const res = await fetch(await url());
    if (!res.ok) throw new Error(`pdf asset ${filename}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

/** getDocument 的参数：几个地址只要不是空的就行（真正取文件走 PdfAssets），cMapPacked 表示映射表是压缩的 .bcmap */
export const PDF_ASSET_OPTIONS = {
  BinaryDataFactory: PdfAssets,
  useWorkerFetch: false,
  cMapUrl: "pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "pdfjs/standard_fonts/",
  wasmUrl: "pdfjs/wasm/",
} as const;
