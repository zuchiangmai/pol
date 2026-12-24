import { type RecapSource, transcriptBytes, translationBytes } from "@pol/app-kit";
import { expect, test } from "vitest";
import {
  documentRole,
  matchesRecap,
  mergeTranscriptSegs,
  pendingMaterials,
  RecapWait,
  recapReferences,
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
