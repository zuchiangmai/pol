import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { parse } from "pptxtojson/dist/index.js";
import { type tNode, parse as xml } from "txml/txml";

const PRESENTATION = "ppt/presentation.xml";
const SLIDE = /^ppt\/slides\/slide(\d+)\.xml$/;
const MAX_PAGES = 2_000;
const MAX_METADATA_BYTES = 32 * 1024 * 1024;
const MAX_BATCH_BYTES = 256 * 1024 * 1024;
const invalid = (): never => {
  throw new Error("Can’t preview this file.");
};
const tags = (data: Uint8Array, name: string): tNode[] => {
  const root = xml(strFromU8(data)).find((node) => typeof node !== "string" && !node.tagName.startsWith("?"));
  if (!root || typeof root === "string") return [];
  return root.children.filter((child): child is tNode => typeof child !== "string" && child.tagName === name);
};

function select(bytes: Uint8Array, include: (name: string) => boolean, limit: number) {
  let entries = 0;
  return unzipSync(bytes, {
    filter: ({ name, originalSize }) => {
      if (++entries > 24000) invalid();
      if (!include(name)) return false;
      limit -= originalSize;
      if (limit < 0) invalid();
      return true;
    },
  });
}

function targets(file: string, rels: Uint8Array) {
  const dir = file.slice(0, file.lastIndexOf("/") + 1);
  const result: string[] = [];
  for (const { attributes: a } of tags(rels, "Relationship")) {
    if (!("Target" in a) || typeof a.Target !== "string" || !("Type" in a) || typeof a.Type !== "string") continue;
    if ("TargetMode" in a && a.TargetMode === "External") continue;
    const kind = a.Type.split("/").pop();
    if (file === PRESENTATION && kind !== "theme") continue;
    if (
      kind === "slide" ||
      kind === "audio" ||
      kind === "video" ||
      kind === "media" ||
      kind === "hyperlink" ||
      kind === "oleObject" ||
      kind === "package"
    )
      continue;
    if (kind === "slideLayout" && !SLIDE.test(file)) continue;
    const path = a.Target.replaceAll("\\", "/");
    const segments: string[] = [];
    for (const bit of (path.startsWith("/") ? path : dir + path).split("/")) {
      if (bit === "..") segments.pop();
      else if (bit && bit !== ".") segments.push(bit);
    }
    if (segments[0] === "ppt") result.push(segments.join("/"));
  }
  return result;
}

export function pptxPages(bytes: Uint8Array) {
  const slides: string[] = [];
  const meta = select(
    bytes,
    (name) => {
      if (SLIDE.test(name)) slides.push(name);
      return name === PRESENTATION || (name.startsWith("ppt/") && name.endsWith(".rels"));
    },
    MAX_METADATA_BYTES,
  );
  if (!slides.length || slides.length > MAX_PAGES || new Set(slides).size !== slides.length) invalid();
  slides.sort((a, b) => Number(SLIDE.exec(a)?.[1]) - Number(SLIDE.exec(b)?.[1]));
  const size = tags(meta[PRESENTATION] ?? invalid(), "p:sldSz")[0]?.attributes;
  const ratio = size && "cx" in size && "cy" in size ? Number(size.cy) / Number(size.cx) : 0;
  if (!Number.isFinite(ratio) || ratio <= 0) invalid();
  const part = (start: number, count: number) => {
    const pages = slides.slice(start, start + count);
    if (start < 0 || !pages.length) invalid();
    const wanted = new Set([PRESENTATION, "ppt/tableStyles.xml", ...pages]);
    for (const file of wanted) {
      const path = file.replace(/([^/]+)$/, "_rels/$1.rels");
      const rels = meta[path];
      if (!rels) continue;
      wanted.add(path);
      for (const target of targets(file, rels)) wanted.add(target);
    }
    const files = select(bytes, (name) => wanted.has(name), MAX_BATCH_BYTES);
    const types = pages
      .map((name) => `<Override PartName="/${name}" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`)
      .join("");
    files["[Content_Types].xml"] = strToU8(
      `<Types><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${types}</Types>`,
    );
    return zipSync(files, { level: 0 });
  };
  return {
    count: slides.length,
    ratio,
    part,
    read(start: number, count: number) {
      const data = part(start, count);
      return parse(data.slice().buffer, { imageMode: "base64", videoMode: "none", audioMode: "none" });
    },
  };
}
