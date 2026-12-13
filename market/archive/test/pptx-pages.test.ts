import { strToU8, unzipSync, zipSync } from "fflate";
import { expect, test } from "vitest";
import { pptxPages } from "../src/client/lib/pptx-pages.ts";

const rel = (type: string, target: string, id = "rId1") =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const relationships = (...entries: string[]) => strToU8(`<Relationships>${entries.join("")}</Relationships>`);
const xml = strToU8;
function deck() {
  const files: Record<string, Uint8Array> = {
    "ppt/presentation.xml": xml(
      '<p:presentation><p:sldIdLst><p:sldId r:id="rId1"/><p:sldId r:id="rId2"/><p:sldId r:id="rId3"/><p:sldId r:id="rId4"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>',
    ),
    "ppt/_rels/presentation.xml.rels": relationships(
      ...[1, 2, 3, 4].map((i) => rel("slide", `slides/slide${i}.xml`, `rId${i}`)),
      rel("theme", "theme/theme1.xml", "rId5"),
    ),
    "ppt/slideLayouts/slideLayout1.xml": xml("<p:sldLayout><p:cSld><p:spTree/></p:cSld></p:sldLayout>"),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": relationships(rel("slideMaster", "../slideMasters/slideMaster1.xml")),
    "ppt/slideMasters/slideMaster1.xml": xml("<p:sldMaster><p:cSld><p:spTree/></p:cSld></p:sldMaster>"),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": relationships(
      rel("theme", "../theme/theme1.xml"),
      rel("image", "../media/master.png", "rId2"),
    ),
    "ppt/theme/theme1.xml": xml("<a:theme/>"),
    "ppt/media/master.png": xml("Master"),
    "ppt/media/clip.mp4": xml("Video"),
  };
  for (const i of [1, 2, 3, 4]) {
    files[`ppt/slides/slide${i}.xml`] = xml(
      `<p:sld><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>Slide ${i}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
    );
    files[`ppt/slides/_rels/slide${i}.xml.rels`] = relationships(
      rel("slideLayout", "../slideLayouts/slideLayout1.xml"),
      rel("image", `../media/${i}.png`, "rId2"),
      rel("video", "../media/clip.mp4", "rId3"),
    );
    files[`ppt/media/${i}.png`] = xml("Image");
  }
  return zipSync(files);
}

test("the first three pages need neither the final slide nor unrelated media, and jumping reads just the requested pages", async () => {
  const pages = pptxPages(deck());
  expect(pages.count).toBe(4);
  expect(pages.ratio).toBeCloseTo(9 / 16);
  const first = unzipSync(pages.part(0, 3));
  expect(first["ppt/media/master.png"]).toBeDefined();
  expect(first["ppt/media/3.png"]).toBeDefined();
  expect(first["ppt/media/clip.mp4"]).toBeUndefined();
  expect(first["ppt/media/4.png"]).toBeUndefined();
  expect(first["ppt/slides/slide4.xml"]).toBeUndefined();
  expect(unzipSync(pages.part(3, 1))["ppt/media/1.png"]).toBeUndefined();
  const result = await pages.read(3, 1);
  expect(result.slides).toHaveLength(1);
  expect(JSON.stringify(result.slides)).toContain("Slide");
  expect(JSON.stringify(result.slides)).toContain("4");
});

test("invalid or out-of-range requests never create a preview", () => {
  expect(() => pptxPages(new Uint8Array())).toThrow();
  expect(() => pptxPages(deck()).part(4, 3)).toThrow();
});
