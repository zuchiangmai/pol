import { type RecapSource, transcriptBytes, translationBytes } from "@pol/app-kit";
import { expect, test } from "vitest";
import {
  documentRole,
  matchesRecap,
  mergeTranscriptSegs,
  pendingMaterials,
  RecapWait,
  recapReferences,
  resolveDocumentRole,
  uniqueSession,
} from "../src/archive-materials.ts";

test("documentRole uses PDF MediaBox/CropBox aspect ratio when dimensions are missing and honors explicitRole", () => {
  const enc = new TextEncoder();
  const blobs = new Map<string, Uint8Array>([
    ["cid-landscape", enc.encode("%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 960 540] >> endobj\n%%EOF\n")],
    ["cid-portrait", enc.encode("%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 595 842] >> endobj\n%%EOF\n")],
    ["cid-rotated", enc.encode("%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 595 842] /Rotate 270 >> endobj\n%%EOF\n")],
  ]);
  const readBlob = (cid: string | undefined) => (cid ? blobs.get(cid) : undefined);

  expect(
    documentRole(readBlob, {
      title: "Talk PDF",
      pages: 20,
      file: { cid: "cid-landscape", type: "application/pdf", size: 100, name: "talk.pdf" },
    }),
  ).toBe("slides");

  expect(
    documentRole(readBlob, {
      title: "Event Notes",
      pages: 9,
      file: { cid: "cid-portrait", type: "application/pdf", size: 100, name: "notes.pdf" },
    }),
  ).toBe("file");

  expect(
    documentRole(readBlob, {
      title: "Rotated Slides",
      pages: 12,
      file: { cid: "cid-rotated", type: "application/pdf", size: 100, name: "rotated.pdf" },
    }),
  ).toBe("slides");

  expect(
    documentRole(
      readBlob,
      {
        title: "Event Notes",
        pages: 9,
        file: { cid: "cid-portrait", type: "application/pdf", size: 100, name: "notes.pdf" },
      },
      "slides",
    ),
  ).toBe("slides");
});

test("documentRole and resolveDocumentRole only read blobs for ambiguous PDFs and preserve partial dims", () => {
  const enc = new TextEncoder();
  const calls: Array<string | undefined> = [];
  const blobs = new Map<string, Uint8Array>([
    ["cid-landscape", enc.encode("%PDF-1.7\n1 0 obj << /Type /Page /MediaBox [0 0 960 540] >> endobj\n%%EOF\n")],
    ["cid-no-box", enc.encode("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n")],
  ]);
  const readBlob = (cid: string | undefined) => {
    calls.push(cid);
    return cid ? blobs.get(cid) : undefined;
  };

  expect(
    documentRole(readBlob, {
      title: "Slides",
      pages: 15,
      file: {
        cid: "cid-pptx",
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        size: 100,
        name: "talk.pptx",
      },
    }),
  ).toBe("slides");
  expect(
    documentRole(readBlob, {
      title: "Keynote",
      pages: 15,
      file: { cid: "cid-key", type: "application/vnd.apple.keynote", size: 100, name: "talk.key" },
    }),
  ).toBe("slides");
  expect(
    documentRole(readBlob, {
      title: "Archive",
      file: { cid: "cid-zip", type: "application/zip", size: 100, name: "bundle.zip" },
    }),
  ).toBe("file");
  expect(
    resolveDocumentRole(readBlob, {
      title: "Exported Deck",
      pages: 15,
      file: { cid: "cid-pptx-pdf", type: "application/pdf", size: 100, name: "exported.pptx.pdf" },
    }),
  ).toBe("slides");
  expect(
    resolveDocumentRole(readBlob, {
      title: "Event Notes",
      pages: 9,
      file: { cid: "cid-summary", type: "application/pdf", size: 100, name: "summary.pdf" },
    }),
  ).toBe("file");
  expect(calls).toEqual([]);

  expect(
    resolveDocumentRole(readBlob, {
      title: "Session Deck",
      pages: 12,
      file: { cid: "cid-missing", type: "application/pdf", size: 100, name: "deck-b.pdf" },
    }),
  ).toBe("pending");
  expect(calls).toEqual(["cid-missing"]);

  expect(
    documentRole(readBlob, {
      title: "Partial Width Only",
      pages: 12,
      w: 800,
      file: { cid: "cid-no-box", type: "application/pdf", size: 100, name: "partial.pdf" },
    }),
  ).toBe("file");
  expect(
    documentRole(readBlob, {
      title: "Partial Width Landscape",
      pages: 12,
      w: 800,
      file: { cid: "cid-landscape", type: "application/pdf", size: 100, name: "partial.pdf" },
    }),
  ).toBe("slides");
});

test("mergeTranscriptSegs merges gap patches without overwriting existing base cues", () => {
  const base = transcriptBytes({
    segs: [
      { t: 1_000, d: 3_000, sp: "2", text: "Base opening." },
      { t: 60_000, d: 4_000, sp: "2", text: "Base closing." },
    ],
  });
  const patch = translationBytes({
    lang: "",
    segs: [
      { t: 1_000, text: "Duplicate ignored." },
      { t: 30_000, text: "Recovered middle." },
      { t: 35_000, text: "   " },
    ],
  });

  expect(mergeTranscriptSegs(base, [patch, undefined])).toEqual([
    { t: 1_000, d: 3_000, sp: "2", text: "Base opening." },
    { t: 30_000, d: 2_000, sp: "1", text: "Recovered middle." },
    { t: 60_000, d: 4_000, sp: "2", text: "Base closing." },
  ]);
});

test("pendingMaterials, recapReferences, matchesRecap, and uniqueSession preserve wait-state matching", () => {
  const row = {
    ref: "did:zu:city~ev-1",
    title: "Session",
    path: "/archive/e/session",
    start: 1000,
    recordings: 1,
    decks: 1,
    links: [],
    photos: 0,
    article: "missing" as const,
    ready: false,
    status: "missing_files",
    recordingRef: "did:zu:sp~tk-1",
    deckRef: "did:zu:sp~dk-1",
  };
  const wait = pendingMaterials(row);
  expect(wait).toEqual({
    event: "did:zu:city~ev-1",
    status: "missing_files",
    recordingRef: "did:zu:sp~tk-1",
    deckRef: "did:zu:sp~dk-1",
  });
  if (!wait) throw new Error("Expected wait target.");
  expect(RecapWait.is(wait)).toBe(true);

  const source: RecapSource = {
    id: "a".repeat(32),
    event: "did:zu:city~ev-1",
    from: ["did:zu:sp~tk-2", "did:zu:sp~dk-1"],
    presentation: "cid-pdf",
    pictures: [],
    replacement: { original: "did:zu:sp~tk-1", offsetMs: 500 },
  };
  const refs = recapReferences(source);
  expect(refs).toEqual({
    event: "did:zu:city~ev-1",
    recordingRef: "did:zu:sp~tk-2",
    deckRef: "did:zu:sp~dk-1",
    originalRecordingRef: "did:zu:sp~tk-1",
  });
  expect(matchesRecap(refs, wait)).toBe(true);
  expect(uniqueSession([row], wait)).toEqual(row);
  expect(uniqueSession([row, { ...row, status: "ready" }], wait)).toBeUndefined();
});
