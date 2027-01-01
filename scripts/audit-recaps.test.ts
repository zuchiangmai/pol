import { createCanvas } from "@napi-rs/canvas";
import { Cid, RAW } from "@pol/zu";
import { expect, test } from "vitest";
import { auditRecaps } from "./audit-recaps.ts";

const site = "https://city.example";
const path = "/archive/b/recap-1234567890";
const ext = "/.well-known/rasl/";
const image = createCanvas(8, 6).toBuffer("image/png");
const cid = Cid.of(RAW, image).toString();
const tag = `<img src="${ext}${cid}" width="8" height="6">`;

function fixture(kind: "slide" | "text" | "cover" = "slide") {
  const files = new Map<string, Uint8Array>();
  const put = (key: string, value: string) => files.set(key, Buffer.from(value));
  put("/sitemap-pages.xml", `<urlset><url><loc>${site}${path}</loc></url></urlset>`);
  files.set(ext + cid, image);
  const paragraphs: unknown[] = [{ text: "A" }];
  if (kind === "slide") paragraphs.push({ kind: "figure", slide: 4, text: "" });
  const bytes = Buffer.from(JSON.stringify({ lang: "en", sections: [{ slide: 1, paragraphs }] }));
  const body = Cid.of(RAW, bytes).toString();
  files.set(ext + body, bytes);
  const md = `---\nlanguage: "en"\n${kind === "cover" ? `cover: "${site}${ext}${cid}"\n` : ""}---\nA\n${kind === "slide" ? `![Slide](${site}${ext}${cid})\n` : ""}`;
  const cover = kind === "cover" ? `<figure data-cover="true">${tag}</figure>` : "";
  const fig = kind === "slide" ? `<figure>${tag}</figure>` : "";
  const html = `<article data-archive-body="${body}" lang="en">${cover}<section><p>A</p>${fig}</section></article>`;
  put(path, html);
  put(`${path}.md`, md);
  const requests: string[] = [];
  const read = async (key: string) => {
    requests.push(key);
    const bytes = files.get(key);
    if (!bytes) throw Error("HTTP 404");
    return bytes;
  };
  return { put, html, md, read, requests };
}

test.each(["text", "cover", "slide"] as const)("audit accepts a complete %s edition", async (kind) => {
  const f = fixture(kind);
  const report = await auditRecaps(site, f.read);
  expect(report.editions[0]?.errors).toEqual([]);
  expect(report).toMatchObject({ works: 1, images: kind === "text" ? 0 : 1, failed: 0 });
});

test("a page issued without its image, at the wrong position or with an unreadable file fails", async () => {
  const f = fixture();
  f.put(path, f.html.replace(tag, ""));
  expect((await auditRecaps(site, f.read)).failed).toBe(1);
  f.put(path, f.html.replace("<p>A</p>", "").replace("</section>", "<p>A</p></section>"));
  expect((await auditRecaps(site, f.read)).editions[0]?.errors).toContain("source: wrong figure position");
  f.put(path, f.html);
  f.put(ext + cid, "truncated");
  expect((await auditRecaps(site, f.read)).editions[0]?.errors.join(" ")).toContain("CID mismatch");
});

test("one bad language cannot borrow another edition's image check", async () => {
  const f = fixture();
  const suffix = "?article=fr";
  f.put("/sitemap-pages.xml", `<loc>${site}${path}</loc><loc>${site}${path}${suffix}</loc>`);
  f.put(`${path}.md${suffix}`, f.md.replace('"en"', '"fr"'));
  f.put(path + suffix, f.html.replace('"en"', '"fr"').replace(tag, ""));
  const result = await auditRecaps(site, f.read);
  expect(result).toMatchObject({ works: 1, images: 1, failed: 1 });
  expect(f.requests.filter((s) => s === ext + cid)).toHaveLength(1);
});

test("an omitted work and a lost cover remain visible against a baseline", async () => {
  const f = fixture("text");
  const report = await auditRecaps(site, f.read, [{ path, cover: cid }, { path: `${path}-missing` }]);
  expect(report.failed).toBe(2);
  expect(report.editions.flatMap((e) => e.errors)).toEqual(expect.arrayContaining(["changed cover", "absent from sitemap"]));
});

test("raw legacy slide references are reported even before the new reader is available", async () => {
  const f = fixture();
  f.put(`${path}.md`, f.md.replace(site + ext + cid, "slide:4"));
  const report = await auditRecaps(site, f.read, [], true);
  expect(report.editions[0]?.errors).toContain("unresolved slide:4");
  expect(f.requests).not.toContain(path);
  const resolved = fixture();
  expect((await auditRecaps(site, resolved.read, report.editions)).failed).toBe(0);
});

test("off-site URLs never become image requests", async () => {
  const f = fixture();
  f.put(`${path}.md`, f.md.replace(site, "https://elsewhere.example"));
  expect((await auditRecaps(site, f.read)).failed).toBe(1);
  expect(f.requests).toEqual(["/sitemap.xml", "/sitemap-pages.xml", "/sitemap-archive.xml", `${path}.md`]);
});
