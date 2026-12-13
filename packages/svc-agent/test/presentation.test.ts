import { expect, test } from "vitest";
import { inspectDeckFile, inspectPresentationLink } from "../src/deck-audio.ts";
import { buildSamplePdf, buildSamplePptx, utf8Bytes } from "./fixtures/event-media.ts";

const keepBlob = (bytes: Uint8Array) => ({ cid: "slide", size: bytes.length });
const url = "https://docs.google.com/presentation/d/sample-id/edit?utm_source=test#slide=id.a1";

test("inspects public Slides via its guarded PPTX export with no caller query, retaining notes", async () => {
  const seen: string[] = [];
  const result = await inspectPresentationLink({
    url,
    keepBlob,
    read: async (link, opts) => {
      seen.push(link);
      expect(opts.acceptUrl?.(new URL("https://example.org/"))).toBe(false);
      expect(opts.acceptUrl?.(new URL("https://doc-10.googleusercontent.com/export"))).toBe(true);
      return { url: link, bytes: buildSamplePptx(), type: "application/octet-stream" };
    },
  });
  expect(seen).toEqual(["https://docs.google.com/presentation/d/sample-id/export/pptx"]);
  expect(result).toMatchObject({ format: "pptx", purpose: "slides", pages: 3 });
  expect(result.slides[0]?.notes).toContain("380ms");
});

test("a slide shortcut yields an actionable link without network authority, and resolves with the injected reader", async () => {
  const bytes = utf8Bytes(JSON.stringify({ url }));
  await expect(inspectDeckFile({ bytes, fileName: "talk.gslides", keepBlob })).rejects.toMatchObject({
    code: "access",
    url: "https://docs.google.com/presentation/d/sample-id/edit",
  });
  await expect(
    inspectDeckFile({ bytes, keepBlob, read: async (link) => ({ url: link, bytes: buildSamplePptx(), type: "application/octet-stream" }) }),
  ).resolves.toMatchObject({ purpose: "slides", pages: 3 });
});

test("do not fetch off-provider links, sign-in forms, or dynamic Keynote pages as if they were decks", async () => {
  const seen: string[] = [];
  const read = async (source: string) => {
    seen.push(source);
    return { url: "https://accounts.google.com/signin", bytes: utf8Bytes("<body>Sign in</body>"), type: "text/html" };
  };
  await expect(inspectPresentationLink({ url: "https://example.org/file", keepBlob, read })).rejects.toMatchObject({ code: "unreadable" });
  await expect(inspectPresentationLink({ url: "https://www.icloud.com/keynote/abc", keepBlob, read })).rejects.toMatchObject({
    code: "export",
  });
  expect(seen).toHaveLength(0);
  await expect(inspectPresentationLink({ url, keepBlob, read })).rejects.toMatchObject({ code: "access" });
  expect(seen).toHaveLength(1);
});

test("public Gamma cards are read in order, with no script text or inferred cards from metadata", async () => {
  const load = (html: string) =>
    inspectPresentationLink({
      url: "https://gamma.app/docs/talk-abc?mode=present",
      keepBlob,
      read: async (link) => ({ url: link, bytes: utf8Bytes(html), type: "text/html" }),
    });
  await expect(load('<title>Login</title><script>document.write("Hello")</script>')).rejects.toMatchObject({ code: "export" });
  const result = await load(
    '<section data-card-id="a"><h1>Morning &amp; Night</h1><p>Light</p><script>x</script></section><section data-card-id="b"><h2>Sleep</h2><p>Clock</p></section>',
  );
  expect(result).toMatchObject({ purpose: "slides", pages: 2 });
  expect(result.slides[0]?.title).toBe("Morning & Night");
  expect(result.slides[0]?.text).not.toContain("<script>");
  expect(result.slides[1]?.bullets).toContain("Clock");
});

test("separates portrait recaps from slide PDFs using the actual PDF, not the upload extension", async () => {
  const rotated = (ratio: string) =>
    new Uint8Array(
      Buffer.from(
        Buffer.from(buildSamplePdf()).toString("latin1").replace("/Type /Pages ", `/Type /Pages /MediaBox [0 0 ${ratio}] `),
        "latin1",
      ),
    );
  expect(await inspectDeckFile({ bytes: rotated("612 792"), fileName: "slides.pptx", keepBlob })).toMatchObject({
    format: "pdf",
    purpose: "document",
  });
  expect(await inspectDeckFile({ bytes: rotated("960 540"), fileName: "file", keepBlob })).toMatchObject({
    format: "pdf",
    purpose: "slides",
  });
  expect(await inspectDeckFile({ bytes: buildSamplePptx(), fileName: "talk.pdf", keepBlob })).toMatchObject({
    format: "pptx",
    purpose: "slides",
  });
});
