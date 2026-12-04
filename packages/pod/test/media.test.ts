import { Cid, RAW } from "@pol/zu";
import { expect, test } from "vitest";
import { buildMirrorFileTree, extForMime, mimeForExt } from "../src/archive.ts";

const AUDIO = ["audio/mpeg", "audio/webm", "audio/ogg", "audio/wav", "audio/flac", "audio/mp4"];

test("every audio type a mirror folder writes reads back as the same type", () => {
  for (const mime of AUDIO) expect(mimeForExt(extForMime(mime)), mime).toBe(mime);
});

test("a ZuTalk master part is mirrored as .flac and a podcast part as .ogg, and .opus files read as Ogg", () => {
  const blob = (mime: string, bytes: number[]) => ({
    cid: Cid.of(RAW, new Uint8Array(bytes)),
    mime,
    bytes: new Uint8Array(bytes),
  });
  const flac = blob("audio/flac", [0x66, 0x4c, 0x61, 0x43]);
  const ogg = blob("audio/ogg", [0x4f, 0x67, 0x67, 0x53]);
  const paths = buildMirrorFileTree({
    by: "did:zu:a",
    at: 0,
    records: [],
    activeRecords: [],
    blobs: [flac, ogg],
  }).map((f) => f.path);
  expect(paths).toContain(`blobs/${flac.cid.toString()}.flac`);
  expect(paths).toContain(`blobs/${ogg.cid.toString()}.ogg`);
  expect(mimeForExt("opus")).toBe("audio/ogg");
});
