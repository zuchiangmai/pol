import { expect, test } from "vitest";
import {
  classifyDocumentRole,
  documentRoleNeedsPdfBytes,
  googleSlidesShortcut,
  pdfBoxAspectRatio,
  presentationFile,
  presentationLink,
  presentationMime,
} from "../src/kinds/presentation.ts";

test.each([
  ["https://docs.google.com/presentation/d/abc123/edit#slide=id.g1", "google-slides"],
  ["https://docs.google.com/presentation/u/0/d/abc-123/view", "google-slides"],
  ["https://docs.google.com/presentation/d/e/xyz/pub?start=false", "google-slides"],
  ["https://gamma.app/docs/intro-abc123?mode=doc", "gamma"],
  ["https://gamma.app/embed/abc123", "gamma"],
  ["https://www.icloud.com/keynote/abc123#Talk", "keynote"],
  ["https://www.icloud.com/#keynote/abc123", "keynote"],
  ["https://drive.google.com/drive/folders/abc123", undefined],
  ["https://docs.google.com/document/d/abc123/edit", undefined],
  ["https://docs.google.com.example.org/presentation/d/abc", undefined],
  ["https://gamma.app/help", undefined],
  ["https://example.org@gamma.app/docs/abc", undefined],
  ["http://www.icloud.com/keynote/abc", undefined],
])("recognizes presentation link %s", (url, format) => {
  expect(presentationLink(url ?? "")).toBe(format);
});

test("recognizes filename and platform MIME hints without conflating uploads with share links", () => {
  expect(presentationFile({ name: "Talk.PPTX", type: "application/vnd.ms-powerpoint" })).toBe("pptx");
  expect(presentationFile({ type: "application/vnd.apple.keynote" })).toBe("key");
  expect(presentationFile({ type: "application/vnd.google-apps.presentation" })).toBe("gslides");
  expect(presentationFile({ type: "application/pdf; charset=binary" })).toBe("pdf");
  expect(presentationFile({ type: "application/octet-stream", name: "Talk.ppt" })).toBe("ppt");
  expect(presentationFile({ name: "talk.key.zip" })).toBeUndefined();
  expect(presentationFile({ type: presentationMime("key") })).toBe("key");
});

test("Google shortcuts only yield a presentation address, never private file details", () => {
  const shortcut = (data: object) => googleSlidesShortcut(new TextEncoder().encode(JSON.stringify(data)));
  expect(shortcut({ doc_id: "test-id", email: "internal", resource_key: "discard" })).toBe(
    "https://docs.google.com/presentation/d/test-id/edit",
  );
  expect(shortcut({ url: "https://docs.google.com/presentation/d/test-id/edit?usp=sharing" })).toBe(
    "https://docs.google.com/presentation/d/test-id/edit",
  );
  expect(shortcut({ url: "https://drive.google.com/drive/folders/abc" })).toBeUndefined();
  expect(shortcut({ doc_id: "path/invalid" })).toBeUndefined();
  expect(shortcut({ url: "https://example.org/not-a-deck" })).toBeUndefined();
});

test("inferPresentationSlides extracts page count and slide text from PPTX and PDF bytes without DOM", async () => {
  const { zipSync } = await import("fflate");
  const { cleanManuscript, compileManuscript, inferPresentationSlides, manuscriptMarkdown } = await import("../src/index.ts");

  const enc = new TextEncoder();
  const pptxBytes = zipSync({
    "[Content_Types].xml": enc.encode("<Types/>"),
    "ppt/slides/slide1.xml": enc.encode("<p:sld><a:t>Opening Thesis</a:t><a:t>Market Signals</a:t></p:sld>"),
    "ppt/slides/slide2.xml": enc.encode("<p:sld><a:t>Mechanism Diagram</a:t></p:sld>"),
    "ppt/slides/slide3.xml": enc.encode("<p:sld><a:t>Closing Boundaries</a:t></p:sld>"),
  });
  const pptxInfo = inferPresentationSlides(pptxBytes, {
    name: "talk.pptx",
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  });
  expect(pptxInfo).toEqual({
    pages: 3,
    texts: ["Opening Thesis Market Signals", "Mechanism Diagram", "Closing Boundaries"],
  });

  const pdfText = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj",
    "4 0 obj << /Length 44 >> stream",
    "BT /F1 18 Tf 72 720 Td (First slide mechanism) Tj ET",
    "endstream endobj",
    "5 0 obj << /Type /Page /Parent 2 0 R /Contents 6 0 R >> endobj",
    "6 0 obj << /Length 45 >> stream",
    "BT /F1 18 Tf 72 720 Td (Second slide boundary) Tj ET",
    "endstream endobj",
    "%%EOF",
  ].join("\n");
  const pdfInfo = inferPresentationSlides(enc.encode(pdfText), { name: "talk.pptx.pdf", type: "application/pdf" });
  expect(pdfInfo).toEqual({
    pages: 2,
    texts: ["First slide mechanism", "Second slide boundary"],
  });

  const photoId = "a".repeat(64);
  const compiled = compileManuscript(
    `# Plain Talk Title\n\nStandfirst lead.\n\n## Mechanism @0:10 #1\n\nBody paragraph.\n\n![](photo:${photoId})\n\n![Chart caption](slide:2)`,
  );
  expect(compiled).toBeDefined();
  expect(compiled?.sections[0]?.paragraphs).toEqual([
    { t: 10_000, text: "Body paragraph." },
    { t: 10_000, kind: "figure", photo: photoId, text: "" },
    { t: 10_000, kind: "figure", slide: 2, text: "Chart caption" },
  ]);
  const cleaned = cleanManuscript(compiled);
  expect(cleaned?.sections[0]?.paragraphs[1]).toEqual({ t: 10_000, kind: "figure", photo: photoId, text: "" });
  expect(manuscriptMarkdown(cleaned!)).toContain(`![](photo:${photoId})`);
});

test("pdfBoxAspectRatio and classifyDocumentRole separate landscape slide PDFs from portrait A4 summaries", () => {
  const enc = new TextEncoder();
  const landscapePdf = enc.encode("%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 960 540] >> endobj\n%%EOF\n");
  const portraitPdf = enc.encode("%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 595 842] >> endobj\n%%EOF\n");
  const rotatedPdf = enc.encode("%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 595 842] /Rotate 90 >> endobj\n%%EOF\n");
  const croppedPortraitPdf = enc.encode(
    "%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 960 540] /CropBox [0 0 595 842] >> endobj\n%%EOF\n",
  );
  const tailPadding = "0".repeat(600_000);
  const largePdf = enc.encode(`%PDF-1.7\n${tailPadding}\n1 0 obj << /Type /Page /MediaBox [0 0 1280 720] >> endobj\n%%EOF\n`);

  const landscapeRatio = pdfBoxAspectRatio(landscapePdf);
  const portraitRatio = pdfBoxAspectRatio(portraitPdf);
  const rotatedRatio = pdfBoxAspectRatio(rotatedPdf);
  const croppedRatio = pdfBoxAspectRatio(croppedPortraitPdf);
  const largeRatio = pdfBoxAspectRatio(largePdf);

  expect(landscapeRatio).toBeCloseTo(16 / 9, 4);
  expect(portraitRatio).toBeCloseTo(595 / 842, 4);
  expect(rotatedRatio).toBeCloseTo(842 / 595, 4);
  expect(croppedRatio).toBeCloseTo(595 / 842, 4);
  expect(largeRatio).toBeCloseTo(16 / 9, 4);
  expect(pdfBoxAspectRatio(enc.encode("not a pdf"))).toBeUndefined();
  expect(pdfBoxAspectRatio(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBeUndefined();

  expect(
    classifyDocumentRole({
      title: "Talk Material",
      fileName: "talk-41p.pdf",
      mime: "application/pdf",
      pages: 41,
      width: landscapeRatio,
      height: landscapeRatio ? 1 : undefined,
    }),
  ).toBe("slides");
  expect(
    classifyDocumentRole({
      title: "Talk Material",
      fileName: "talk-9p.pdf",
      mime: "application/pdf",
      pages: 9,
      width: portraitRatio,
      height: portraitRatio ? 1 : undefined,
    }),
  ).toBe("file");
  expect(
    classifyDocumentRole({
      title: "Rotated Deck",
      fileName: "deck.pdf",
      mime: "application/pdf",
      pages: 12,
      width: rotatedRatio,
      height: rotatedRatio ? 1 : undefined,
    }),
  ).toBe("slides");
  expect(
    classifyDocumentRole({
      title: "Cropped Handout",
      fileName: "doc.pdf",
      mime: "application/pdf",
      pages: 12,
      width: croppedRatio,
      height: croppedRatio ? 1 : undefined,
    }),
  ).toBe("file");
});

test("documentRoleNeedsPdfBytes only requests bytes for ambiguous dims-less PDFs", () => {
  expect(
    documentRoleNeedsPdfBytes({
      title: "Session Deck",
      fileName: "deck-b.pdf",
      mime: "application/pdf",
      pages: 12,
    }),
  ).toBe(true);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Event Booklet",
      fileName: "booklet.pdf",
      mime: "application/pdf",
      pages: 9,
    }),
  ).toBe(true);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Unknown Pages",
      fileName: "talk.pdf",
      mime: "application/pdf",
    }),
  ).toBe(true);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Partial Dims",
      fileName: "talk.pdf",
      mime: "application/pdf",
      pages: 12,
      width: 800,
    }),
  ).toBe(true);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Single Page Slides",
      fileName: "slides.pdf",
      mime: "application/pdf",
      pages: 1,
    }),
  ).toBe(true);

  expect(
    documentRoleNeedsPdfBytes({
      title: "Exported Deck",
      fileName: "exported.pptx.pdf",
      mime: "application/pdf",
      pages: 12,
    }),
  ).toBe(false);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Keynote Export",
      fileName: "talk.key.pdf",
      mime: "application/pdf",
      pages: 12,
    }),
  ).toBe(false);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Talk Notes",
      fileName: "summary.pdf",
      mime: "application/pdf",
      pages: 9,
    }),
  ).toBe(false);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Session Handout",
      fileName: "doc.pdf",
      mime: "application/pdf",
      pages: 9,
    }),
  ).toBe(false);
  expect(
    documentRoleNeedsPdfBytes({
      title: "PowerPoint Deck",
      fileName: "talk.pptx",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      pages: 12,
    }),
  ).toBe(false);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Bundle",
      fileName: "assets.zip",
      mime: "application/zip",
    }),
  ).toBe(false);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Sized PDF",
      fileName: "talk.pdf",
      mime: "application/pdf",
      pages: 12,
      width: 960,
      height: 540,
    }),
  ).toBe(false);
  expect(
    documentRoleNeedsPdfBytes({
      title: "Explicit Override",
      fileName: "talk.pdf",
      mime: "application/pdf",
      pages: 12,
      explicitRole: "file",
    }),
  ).toBe(false);
  expect(
    documentRoleNeedsPdfBytes({
      title: "One Page Poster",
      fileName: "poster.pdf",
      mime: "application/pdf",
      pages: 1,
    }),
  ).toBe(false);
});
