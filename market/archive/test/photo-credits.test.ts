// @vitest-environment happy-dom

import { expect, test, vi } from "vitest";
import { photoCredits } from "../src/client/lib/photo-credits.ts";

const bytes = (s: string) => [...new TextEncoder().encode(s)];
const be = (n: number) => [n >> 8, n & 255];
const app = (id: number, data: number[]) => [255, id, ...be(data.length + 2), ...data];
const jpeg = (...parts: number[][]) => new Blob([new Uint8Array([255, 216, ...parts.flat(), 255, 217])], { type: "image/jpeg" });
const empty = { names: [], keywords: [] };
const field = (key: number, text: string) => [28, 2, key, ...be(bytes(text).length), ...bytes(text)];
const block = (id: number, body: number[]) => [
  ...bytes("8BIM"),
  ...be(id),
  0,
  0,
  0,
  0,
  ...be(body.length),
  ...body,
  ...Array(body.length % 2).fill(0),
];
const iptc = (...fields: number[][]) =>
  app(237, [...bytes("Photoshop 3.0\0"), ...block(0x040f, field(80, "Ignore")), ...block(0x0404, fields.flat())]);
const xmp = (data: string) => app(225, bytes(`http://ns.adobe.com/xap/1.0/\0${data}`));
const packet = (fields: string) =>
  xmp(`<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">${fields}</rdf:Description>
    </rdf:RDF></x:xmpmeta>`);
const exif = (artist: string, le: boolean) => {
  const short = (n: number) => (le ? be(n).reverse() : be(n));
  const word = (n: number) => (le ? [...short(n), 0, 0] : [0, 0, ...short(n)]);
  const author = bytes(`${artist}\0`);
  const topics = [..."设计;Paper;Paper\0"].flatMap((ch) => be(ch.charCodeAt(0)).reverse());
  const start = 8 + 2 + 3 * 12 + 4;
  return app(225, [
    ...bytes(`Exif\0\0${le ? "II" : "MM"}`),
    ...short(42),
    ...word(8),
    ...short(3),
    ...short(0x013b),
    ...short(2),
    ...word(author.length),
    ...(author.length <= 4 ? [...author, ...Array(4 - author.length).fill(0)] : word(start)),
    ...short(0x9c9e),
    ...short(1),
    ...word(topics.length),
    ...word(start + author.length),
    ...short(0xa430),
    ...short(2),
    ...word(4),
    ...bytes("Spy\0"),
    ...word(0),
    ...author,
    ...topics,
  ]);
};

test.each([true, false])("reads EXIF Artist and XPKeywords without camera owner, little endian=%s", async (le) => {
  for (const name of ["ART", "Studio"]) {
    expect(await photoCredits(jpeg(exif(name, le)))).toEqual({ names: [name], keywords: ["设计", "Paper"] });
  }
});

test("IPTC bylines and keywords keep source order without copyright, location or non-IPTC resources", async () => {
  const data = iptc(
    field(80, "Studio"),
    field(80, "海风"),
    field(80, " Studio "),
    field(25, "Forest"),
    field(25, "植物"),
    field(90, "City"),
    field(116, "Owner"),
  );
  expect(await photoCredits(jpeg(data))).toEqual({ names: ["Studio", "海风"], keywords: ["Forest", "植物"] });
});

test("reads only direct XMP Dublin Core author and topic lists on the photo", async () => {
  const data = packet(`<dc:creator><rdf:Seq><rdf:li>Studio &amp; Co</rdf:li><rdf:li>墨</rdf:li></rdf:Seq></dc:creator>
    <dc:subject><rdf:Bag><rdf:li>Design</rdf:li><rdf:li>Design</rdf:li></rdf:Bag></dc:subject>
    <dc:relation><rdf:Description><dc:creator><rdf:Seq><rdf:li>Other</rdf:li></rdf:Seq></dc:creator></rdf:Description></dc:relation>`);
  expect(await photoCredits(jpeg(data))).toEqual({ names: ["Studio & Co", "墨"], keywords: ["Design"] });
});

test("does not create an additional author from conflicting copies", async () => {
  const names = packet("<dc:creator><rdf:Seq><rdf:li>Studio</rdf:li></rdf:Seq></dc:creator>");
  expect((await photoCredits(jpeg(names, exif("Studio", true)))).names).toEqual(["Studio"]);
  expect((await photoCredits(jpeg(names, exif("Other", true)))).names).toEqual([]);
});

test("does not attribute a related XMP document or a placeholder to the photo", async () => {
  const unrelated = xmp(`<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/">
    <rdf:Description rdf:about="related"><dc:creator><rdf:Seq><rdf:li>Not the photographer</rdf:li></rdf:Seq></dc:creator></rdf:Description>
    </rdf:RDF>`);
  expect(await photoCredits(jpeg(unrelated, iptc(field(80, "Unknown"), field(80, "匿名"))))).toEqual(empty);
});

test("rejects markup, directional overrides, URLs, indirection, controls and blank or oversized tags", async () => {
  const data = iptc(
    field(80, "<img>"),
    field(80, "https://example.org"),
    field(80, "x\u202ey"),
    field(80, "did:web:example.org"),
    field(25, "a\0b"),
    field(25, " "),
    field(25, "x".repeat(61)),
  );
  expect(await photoCredits(jpeg(data))).toEqual(empty);
  expect(await photoCredits(jpeg(xmp('<!DOCTYPE x [<!ENTITY bad "Other">]><x>&bad;</x>')))).toEqual(empty);
});

test("never reads entropy data and handles broken, truncated and oversized metadata", async () => {
  const oversized = jpeg(iptc(...Array.from({ length: 50 }, (_, i) => field(25, `Topic${i}`))));
  expect((await photoCredits(oversized)).keywords).toHaveLength(8);
  const ignored = iptc(field(80, "Ignore"));
  for (const file of [
    new Blob(),
    new Blob([new Uint8Array(ignored)]),
    jpeg([255, 218], ignored),
    jpeg([255, 225, 0, 0], ignored),
    jpeg([255, 225, 255, 255], ignored),
    jpeg(app(225, bytes("Exif\0\0II*\0"))),
    jpeg(iptc([28, 2, 80, 255, 255])),
    jpeg(...Array.from({ length: 20 }, () => ignored)),
  ]) {
    expect(await photoCredits(file)).toEqual(empty);
  }
  const file = jpeg();
  const slice = vi.spyOn(file, "slice").mockImplementation(() => {
    throw new Error("Unreadable");
  });
  expect(await photoCredits(file)).toEqual(empty);
  expect(slice.mock.calls[0]?.[1]).toBeLessThanOrEqual(512 * 1024);
});
