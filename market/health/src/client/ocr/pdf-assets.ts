import { timedFetch } from "../lib/limits.ts";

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

export class PdfAssets {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    const url = FILES[kind as keyof typeof FILES]?.[filename];
    if (!url) throw new Error(`pdf asset not bundled: ${kind}/${filename}`);
    const res = await timedFetch(await url());
    if (!res.ok) throw new Error(`pdf asset ${filename}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

export const PDF_ASSET_OPTIONS = {
  BinaryDataFactory: PdfAssets,
  useWorkerFetch: false,
  cMapUrl: "pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "pdfjs/standard_fonts/",
  wasmUrl: "pdfjs/wasm/",
} as const;
