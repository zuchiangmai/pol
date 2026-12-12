import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateRawSync, deflateSync } from "node:zlib";
import { readDeckArticle, transcriptBytes } from "@pol/app-kit";
import { Storage } from "@pol/host";
import { asArray, asObject, CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, Cid, encode, RAW, randomSecretKey, recordCid, secretKeySigner, signRecord, toHex, type ValueMap } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { HostAttachmentStore, inspectDeckFile, synthesizeDeckArticle, transcribeHostAudio } from "../src/deck-audio.ts";
import { queryCityPlugin } from "../src/plugin-bridge.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { SessionTaintTracker } from "../src/taint.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const CURATOR = "did:zu:cuuuuuuuuuuuuuuuuuuuuuuu";
const COORD = "did:zu:cooooooooooooooooooooooo";

const SAMPLE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf,
  0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const SAMPLE_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

const SAMPLE_M4A = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00, 0x4d, 0x34, 0x41, 0x20, 0x6d, 0x70, 0x34,
  0x32, 0x00, 0x00, 0x00, 0x08, 0x6d, 0x64, 0x61, 0x74, 0x01, 0x02, 0x03, 0x04,
]);

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-deck-audio-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    c ^= bytes[i] ?? 0;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipArchive(files: readonly { readonly name: string; readonly data: Uint8Array; readonly store?: boolean }[]): Uint8Array {
  const localChunks: Uint8Array[] = [];
  const cdChunks: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBytes = new Uint8Array(Buffer.from(file.name, "utf8"));
    const method = file.store ? 0 : 8;
    const comp = file.store ? file.data : new Uint8Array(deflateRawSync(file.data));
    const crc = crc32(file.data);

    const localHeader = new Uint8Array(30 + nameBytes.byteLength);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, comp.byteLength, true);
    lv.setUint32(22, file.data.byteLength, true);
    lv.setUint16(26, nameBytes.byteLength, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localChunks.push(localHeader, comp);

    const cdHeader = new Uint8Array(46 + nameBytes.byteLength);
    const cv = new DataView(cdHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, comp.byteLength, true);
    cv.setUint32(24, file.data.byteLength, true);
    cv.setUint16(28, nameBytes.byteLength, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cdHeader.set(nameBytes, 46);
    cdChunks.push(cdHeader);

    offset += localHeader.byteLength + comp.byteLength;
  }

  const cdSize = cdChunks.reduce((sum, c) => sum + c.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + cdSize + eocd.byteLength;
  const out = new Uint8Array(totalLen);
  let cursor = 0;
  for (const chunk of [...localChunks, ...cdChunks, eocd]) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return out;
}

function utf8Bytes(xml: string): Uint8Array {
  return new Uint8Array(Buffer.from(xml, "utf8"));
}

function buildSamplePptx(): Uint8Array {
  const presentationXml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
    "  <p:sldIdLst>",
    '    <p:sldId id="256" r:id="rId2"/>',
    '    <p:sldId id="257" r:id="rId1"/>',
    '    <p:sldId id="258" r:id="rId3"/>',
    "  </p:sldIdLst>",
    "</p:presentation>",
  ].join("\n");

  const presentationRels = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>',
    '  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>',
    '  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>',
    "</Relationships>",
  ].join("\n");

  const slide1Xml = [
    '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
    "  <p:cSld><p:spTree>",
    '    <p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Sub-Second BFT Finality</a:t></a:r></a:p></p:txBody></p:sp>',
    '    <p:sp><p:nvSpPr><p:nvPr><p:ph type="subTitle"/></p:nvPr></p:nvSpPr><p:txBody>',
    "      <a:p><a:r><a:t>Two-round pipelined quorum certificates</a:t></a:r></a:p>",
    "      <a:p><a:r><a:t>Zero leader timeout bottlenecks under partial synchrony</a:t></a:r></a:p>",
    "    </p:txBody></p:sp>",
    '    <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp>',
    "  </p:spTree></p:cSld>",
    "</p:sld>",
  ].join("\n");

  const slide1Rels = [
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>',
    "</Relationships>",
  ].join("\n");

  const notes1Xml = [
    '<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
    "  <p:cSld><p:spTree>",
    '    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Emphasize 380ms median commit latency across 128 global validators.</a:t></a:r></a:p></p:txBody></p:sp>',
    '    <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp>',
    "  </p:spTree></p:cSld>",
    "</p:notes>",
  ].join("\n");

  const slide2Xml = [
    '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
    "  <p:cSld><p:spTree>",
    '    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t> optimistic Dag Transport &amp; Topology</a:t></a:r></a:p></p:txBody></p:sp>',
    "    <p:sp><p:nvSpPr><p:nvPr/></p:nvSpPr><p:txBody>",
    "      <a:p><a:r><a:t>Decouples transaction dissemination from ordering</a:t></a:r></a:p>",
    "      <a:p><a:r><a:t>Erasure-coded chunks saturate WAN bandwidth</a:t></a:r></a:p>",
    "    </p:txBody></p:sp>",
    '    <p:pic><p:blipFill><a:blip r:embed="rIdImg1"/></p:blipFill></p:pic>',
    "  </p:spTree></p:cSld>",
    "</p:sld>",
  ].join("\n");

  const slide2Rels = [
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '  <Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/diagram.png"/>',
    "</Relationships>",
  ].join("\n");

  const slide3Xml = [
    '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">',
    "  <p:cSld><p:spTree>",
    '    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>WAN Benchmark Results</a:t></a:r></a:p></p:txBody></p:sp>',
    "    <p:graphicFrame><a:graphic><a:graphicData><a:tbl>",
    "      <a:tr><a:tc><a:txBody><a:p><a:r><a:t>128 Nodes</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>380 ms p50</a:t></a:r></a:p></a:txBody></a:tc></a:tr>",
    "      <a:tr><a:tc><a:txBody><a:p><a:r><a:t>Throughput</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>140,000 tx/s</a:t></a:r></a:p></a:txBody></a:tc></a:tr>",
    "    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>",
    "  </p:spTree></p:cSld>",
    "</p:sld>",
  ].join("\n");

  return buildZipArchive([
    { name: "ppt/presentation.xml", data: utf8Bytes(presentationXml) },
    { name: "ppt/_rels/presentation.xml.rels", data: utf8Bytes(presentationRels) },
    { name: "ppt/slides/slide1.xml", data: utf8Bytes(slide1Xml) },
    { name: "ppt/slides/_rels/slide1.xml.rels", data: utf8Bytes(slide1Rels) },
    { name: "ppt/notesSlides/notesSlide1.xml", data: utf8Bytes(notes1Xml) },
    { name: "ppt/slides/slide2.xml", data: utf8Bytes(slide2Xml) },
    { name: "ppt/slides/_rels/slide2.xml.rels", data: utf8Bytes(slide2Rels) },
    { name: "ppt/slides/slide3.xml", data: utf8Bytes(slide3Xml) },
    { name: "ppt/media/diagram.png", data: SAMPLE_PNG, store: true },
  ]);
}

function buildSamplePdf(): Uint8Array {
  const page1Stream = new Uint8Array(
    deflateSync(
      Buffer.from(
        "BT /F1 24 Tf 72 640 Td (Zero-Knowledge Rollup Architecture) Tj 0 -36 Td [(Recursive ) -180 (SNARKs ) -180 (compress ) -180 (state )] TJ ET",
        "latin1",
      ),
    ),
  );
  const page2Stream = new Uint8Array(
    deflateSync(
      Buffer.from("BT /F1 24 Tf 72 640 Td (Hardware Prover Benchmarks) Tj T* (GPU cluster hits 1.2s block proof) Tj ET", "latin1"),
    ),
  );

  const chunks: Uint8Array[] = [];
  const pushLatin1 = (s: string): void => {
    chunks.push(new Uint8Array(Buffer.from(s, "latin1")));
  };

  pushLatin1("%PDF-1.4\n");
  pushLatin1("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  pushLatin1("2 0 obj\n<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>\nendobj\n");
  pushLatin1("3 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>\nendobj\n");
  pushLatin1(`4 0 obj\n<< /Length ${page1Stream.byteLength} /Filter /FlateDecode >>\nstream\n`);
  chunks.push(page1Stream);
  pushLatin1("\nendstream\nendobj\n");
  pushLatin1("5 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 6 0 R /Resources << /XObject << /Im1 7 0 R >> >> >>\nendobj\n");
  pushLatin1(`6 0 obj\n<< /Length ${page2Stream.byteLength} /Filter /FlateDecode >>\nstream\n`);
  chunks.push(page2Stream);
  pushLatin1("\nendstream\nendobj\n");
  pushLatin1(
    `7 0 obj\n<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${SAMPLE_JPEG.byteLength} >>\nstream\n`,
  );
  chunks.push(SAMPLE_JPEG);
  pushLatin1("\nendstream\nendobj\n%%EOF\n");

  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

function readStoredHostBlob(root: string, rawCid: string): Uint8Array {
  const parsed = Cid.parse(rawCid);
  const p = join(root, "blobs", toHex(parsed.digest.subarray(0, 1)), parsed.toString());
  return new Uint8Array(readFileSync(p));
}

async function putTestRecord(
  storage: Storage,
  by: string,
  to: string,
  type: string,
  key: string,
  body: ValueMap,
  at: number,
  blobs: readonly { readonly cid: Cid; readonly bytes: Uint8Array }[] = [],
): Promise<Cid> {
  const signer = secretKeySigner(randomSecretKey());
  const bytes = encode(body);
  const bCid = bodyCid(body);
  const header = await signRecord({ by, to, type, key, at, prev: [], body: bCid }, signer);
  const cid = recordCid(header);
  const headerBytes = encode(header);
  storage.write(() => {
    storage.catalog.add(cid, headerBytes, header, false);
    storage.catalog.putBody(by, bCid, bytes);
    for (const b of blobs) {
      const p = join(storage.root, "blobs", toHex(b.cid.digest.subarray(0, 1)), b.cid.toString());
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, b.bytes);
    }
  }, at);
  return cid;
}

test("HostAttachmentStore stages, copies, prunes, deletes, and blocks path escapes on disk and in memory", () => {
  const dir = makeTempDir();
  for (const store of [new HostAttachmentStore(dir), new HostAttachmentStore()]) {
    store.stageFiles("job_a", [
      { path: "inputs/deck.pptx", bytes: new Uint8Array([1, 2, 3]) },
      { path: "/workspace/inputs/audio.m4a", bytes: new Uint8Array([4, 5, 6, 7]) },
    ]);
    expect(store.listFiles("job_a")).toEqual(["inputs/audio.m4a", "inputs/deck.pptx"]);
    expect(store.readFile("job_a", "/workspace/inputs/deck.pptx")).toEqual(new Uint8Array([1, 2, 3]));
    expect(store.readFile("job_a", "audio.m4a")).toEqual(new Uint8Array([4, 5, 6, 7]));

    store.copyJobFiles("job_a", "job_b");
    expect(store.listFiles("job_b")).toEqual(["inputs/audio.m4a", "inputs/deck.pptx"]);

    store.stageFiles("job_c", [{ path: "inputs/c.txt", bytes: new Uint8Array([9]) }]);
    store.pruneOldJobs(2);
    expect(store.listFiles("job_a")).toEqual([]);
    expect(store.listFiles("job_b").length).toBe(2);
    expect(store.listFiles("job_c").length).toBe(1);

    store.deleteJob("job_b");
    expect(store.listFiles("job_b")).toEqual([]);
    expect(() => store.readFile("job_c", "../../etc/passwd")).toThrow(/escapes/);
  }
});

test("inspectDeckFile extracts .pptx presentation order, notes, media, and .pdf FlateDecode + DCTDecode into 1280x720 SVG slide blobs", async () => {
  const keptBlobs = new Map<string, { readonly bytes: Uint8Array; readonly mime: string }>();
  const keepBlob = (bytes: Uint8Array, mime: string) => {
    const cid = Cid.of(RAW, bytes).toString();
    keptBlobs.set(cid, { bytes, mime });
    return { cid, size: bytes.byteLength };
  };

  const pptxRes = await inspectDeckFile({
    bytes: buildSamplePptx(),
    fileName: "consensus.pptx",
    keepBlob,
  });

  expect(pptxRes.format).toBe("pptx");
  expect(pptxRes.title).toBe("Sub-Second BFT Finality");
  expect(pptxRes.pages).toBe(3);
  expect(pptxRes.slides[0]?.title).toBe("Sub-Second BFT Finality");
  expect(pptxRes.slides[0]?.notes).toContain("380ms median commit latency");
  expect(pptxRes.slides[1]?.title).toBe("optimistic Dag Transport & Topology");
  expect(pptxRes.slides[1]?.mediaCids.length).toBe(1);
  expect(pptxRes.slides[1]?.mediaCids[0]).toMatch(/^bafkrei/);
  expect(pptxRes.slides[2]?.bullets).toContain("128 Nodes · 380 ms p50");

  for (const slide of pptxRes.slides) {
    expect(slide.slideCid).toMatch(/^bafkrei/);
    const svgEntry = keptBlobs.get(slide.slideCid);
    expect(svgEntry?.mime).toBe("image/svg+xml");
    const svgText = Buffer.from(svgEntry?.bytes ?? []).toString("utf8");
    expect(svgText).toContain('width="1280" height="720" viewBox="0 0 1280 720"');
    expect(svgText).toContain("#FAF9F5");
    expect(svgText).toContain("#18181B");
  }
  const slide2Svg = Buffer.from(keptBlobs.get(pptxRes.slides[1]?.slideCid ?? "")?.bytes ?? []).toString("utf8");
  expect(slide2Svg).toContain("data:image/png;base64,");

  const pdfRes = await inspectDeckFile({
    bytes: buildSamplePdf(),
    fileName: "zk-rollup.pdf",
    keepBlob,
  });
  expect(pdfRes.format).toBe("pdf");
  expect(pdfRes.pages).toBe(2);
  expect(pdfRes.slides[0]?.title).toBe("Zero-Knowledge Rollup Architecture");
  expect(pdfRes.slides[0]?.bullets[0]).toContain("Recursive SNARKs compress state");
  expect(pdfRes.slides[1]?.title).toBe("Hardware Prover Benchmarks");
  expect(pdfRes.slides[1]?.mediaCids.length).toBe(1);
  const pdfSlide2Svg = Buffer.from(keptBlobs.get(pdfRes.slides[1]?.slideCid ?? "")?.bytes ?? []).toString("utf8");
  expect(pdfSlide2Svg).toContain("data:image/jpeg;base64,");
});

test("transcribeHostAudio parses subtitles with zero network calls and routes binary audio across OpenAI, Groq, and Soniox STT chains", async () => {
  const dir = makeTempDir();
  const attachments = new HostAttachmentStore(dir);
  const srtText = [
    "1",
    "00:00:02,000 --> 00:00:08,500",
    "Pipelined BFT commits blocks in two network hops.",
    "",
    "2",
    "00:01:05,000 --> 00:01:14,000",
    "Decoupling data availability saturates WAN links.",
  ].join("\n");
  const vttText = ["WEBVTT", "", "00:00.500 --> 00:06.000", "<v Speaker 1>Hardware provers cut proof latency below two seconds.</v>"].join(
    "\n",
  );
  const jsonBytes = transcriptBytes({
    segs: [
      { t: 4_000, d: 3_500, sp: "alice", text: "First recorded take segment." },
      { t: 12_000, d: 5_000, sp: "alice", text: "Second recorded take segment." },
    ],
  });

  attachments.stageFiles("job_sub", [
    { path: "inputs/talk.srt", bytes: utf8Bytes(srtText) },
    { path: "inputs/talk.vtt", bytes: utf8Bytes(vttText) },
    { path: "inputs/talk.json", bytes: jsonBytes },
  ]);

  const fromSrt = await transcribeHostAudio({ jobId: "job_sub", path: "inputs/talk.srt", attachments });
  expect(fromSrt.source).toBe("subtitle");
  expect(fromSrt.segments.length).toBe(2);
  expect(fromSrt.segments[0]?.startMs).toBe(2_000);
  expect(fromSrt.segments[1]?.timeLabel).toBe("01:05");

  const fromVtt = await transcribeHostAudio({ jobId: "job_sub", path: "inputs/talk.vtt", attachments });
  expect(fromVtt.segments[0]?.speaker).toBe("Speaker 1");
  expect(fromVtt.segments[0]?.text).toContain("Hardware provers");

  const fromJson = await transcribeHostAudio({ jobId: "job_sub", path: "inputs/talk.json", attachments });
  expect(fromJson.segments.length).toBe(2);
  expect(fromJson.segments[1]?.startMs).toBe(12_000);

  attachments.stageFiles("job_audio", [{ path: "inputs/session.m4a", bytes: SAMPLE_M4A }]);

  const sttHits: string[] = [];
  const fakeSttFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    sttHits.push(`${method} ${url}`);
    if (url === "https://api.soniox.com/v1/files" && method === "POST") {
      return new Response(JSON.stringify({ id: "file_sx_1" }), { status: 200 });
    }
    if (url === "https://api.soniox.com/v1/transcriptions" && method === "POST") {
      return new Response(JSON.stringify({ id: "tr_sx_1" }), { status: 200 });
    }
    if (url === "https://api.soniox.com/v1/transcriptions/tr_sx_1" && method === "GET") {
      return new Response(JSON.stringify({ id: "tr_sx_1", status: "completed" }), { status: 200 });
    }
    if (url === "https://api.soniox.com/v1/transcriptions/tr_sx_1/transcript" && method === "GET") {
      return new Response(
        JSON.stringify({
          tokens: [
            { text: "Pipelined ", start_ms: 1_000, end_ms: 1_500, speaker: "1" },
            { text: "quorums reach finality in 380ms.", start_ms: 1_500, end_ms: 4_200, speaker: "1" },
          ],
        }),
        { status: 200 },
      );
    }
    if (method === "DELETE") {
      return new Response("{}", { status: 200 });
    }
    if (url === "https://api.groq.com/openai/v1/audio/transcriptions") {
      return new Response(
        JSON.stringify({
          segments: [
            { start: 0.5, end: 5.2, text: "Groq Whisper segment one." },
            { start: 6.0, end: 11.4, text: "Groq Whisper segment two." },
          ],
        }),
        { status: 200 },
      );
    }
    if (url === "https://api.openai.com/v1/audio/transcriptions") {
      return new Response(JSON.stringify({ text: "OpenAI transcribed sentence one. OpenAI sentence two." }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };

  const sonioxHub = new CityServiceHub({
    root: dir,
    city: CITY,
    env: { SONIOX_API_KEY: "sx-key" },
    fetcher: fakeSttFetch,
  });
  const sxRes = await transcribeHostAudio({
    jobId: "job_audio",
    path: "/workspace/inputs/session.m4a",
    attachments,
    hub: sonioxHub,
    sleep: async () => undefined,
  });
  expect(sxRes.source).toBe("soniox");
  expect(sxRes.segments[0]?.text).toContain("380ms");
  expect(sttHits).toContain("DELETE https://api.soniox.com/v1/files/file_sx_1");

  const groqDir = makeTempDir();
  const groqHub = new CityServiceHub({
    root: groqDir,
    city: CITY,
    env: { GROQ_API_KEY: "gq-key" },
    fetcher: fakeSttFetch,
  });
  groqHub.saveRoutes({
    ai: { main: { provider: "deepseek", model: "deepseek-chat" }, fallbacks: [] },
    art: { provider: "openrouter", model: "google/gemini-2.5-flash-image" },
    stt: { provider: "groq", model: "whisper-large-v3-turbo" },
    customProviders: [],
  });
  const gqRes = await transcribeHostAudio({ jobId: "job_audio", path: "inputs/session.m4a", attachments, hub: groqHub });
  expect(gqRes.source).toBe("groq");
  expect(gqRes.segments.length).toBe(2);
  expect(gqRes.segments[0]?.startMs).toBe(500);

  const oaDir = makeTempDir();
  const oaHub = new CityServiceHub({
    root: oaDir,
    city: CITY,
    env: { OPENAI_API_KEY: "oa-key" },
    fetcher: fakeSttFetch,
  });
  oaHub.saveRoutes({
    ai: { main: { provider: "openai", model: "gpt-4o" }, fallbacks: [] },
    art: { provider: "openai", model: "gpt-image-1" },
    stt: { provider: "openai", model: "gpt-4o-mini-transcribe" },
    customProviders: [],
  });
  const oaRes = await transcribeHostAudio({ jobId: "job_audio", path: "inputs/session.m4a", attachments, hub: oaHub });
  expect(oaRes.source).toBe("openai");
  expect(oaRes.segments.length).toBe(2);
});

test("query_plugin(plugin: 'archive') includes tape/* and enriches decks with docCid, docMime, coverCid, take, and folded arc/article chapters", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  try {
    const docBytes = buildSamplePdf();
    const docCid = Cid.of(RAW, docBytes);
    const coverCid = Cid.of(RAW, SAMPLE_PNG);
    const articleBytes = utf8Bytes(
      JSON.stringify({
        lang: "en",
        sections: [
          {
            slide: 1,
            t: 0,
            paragraphs: [{ t: 0, text: "Zero-knowledge rollups compress batch execution into succinct proofs." }],
          },
          {
            slide: 2,
            t: 45_000,
            paragraphs: [{ t: 45_000, text: "Distributed GPU clusters generate block proofs in 1.2 seconds." }],
          },
        ],
      }),
    );
    const articleCid = Cid.of(RAW, articleBytes);

    await putTestRecord(
      storage,
      CURATOR,
      CITY,
      "tape/take",
      "take_zk_1",
      {
        event: `${COORD}~ev_zk`,
        title: "ZK Rollup Keynote Recording",
        start: 1_700_000_000_000,
        end: 1_700_000_120_000,
        marks: [{ at: 46_000, text: "1.2s block proof milestone" }],
      },
      1_000,
    );

    await putTestRecord(
      storage,
      CURATOR,
      CITY,
      "arc/deck",
      "deck_zk_1",
      {
        title: "ZK Rollup Architecture",
        pages: 2,
        files: [{ cid: docCid.toString(), type: "application/pdf", size: docBytes.byteLength, name: "zk.pdf" }],
        cover: { cid: coverCid.toString(), type: "image/png", size: SAMPLE_PNG.byteLength, w: 1280, h: 720 },
        take: `${CURATOR}~take_zk_1`,
      },
      2_000,
      [
        { cid: docCid, bytes: docBytes },
        { cid: coverCid, bytes: SAMPLE_PNG },
      ],
    );

    await putTestRecord(
      storage,
      CURATOR,
      CITY,
      "arc/article",
      "art_zk_1",
      {
        deck: `${CURATOR}~deck_zk_1`,
        lang: "en",
        file: articleCid.toString(),
        size: articleBytes.byteLength,
      },
      3_000,
      [{ cid: articleCid, bytes: articleBytes }],
    );

    const res = await queryCityPlugin(
      {
        storage,
        city: CITY,
        asker: CURATOR,
        owner: CURATOR,
        jobId: "job_arc_query",
        taint: new SessionTaintTracker(),
        is: (_did, who) => who === "resident" || who === "curator",
      },
      { plugin: "archive" },
    );

    const decks = asArray(res.decks) ?? [];
    expect(decks.length).toBe(1);
    const deck = asObject(decks[0]);
    expect(deck?.docCid).toBe(docCid.toString());
    expect(deck?.docMime).toBe("application/pdf");
    expect(deck?.coverCid).toBe(coverCid.toString());
    expect(deck?.take).toBe(`${CURATOR}~take_zk_1`);
    const chapters = asArray(deck?.chapters) ?? [];
    expect(chapters.length).toBe(2);
    expect(asObject(chapters[0])?.slide).toBe(1);
    expect(asObject(chapters[1])?.slide).toBe(2);
    expect(asObject(chapters[1])?.timeLabel).toBe("00:45");
    expect(asObject(chapters[1])?.quote).toContain("1.2s block proof milestone");
  } finally {
    storage.close();
  }
});

test("full 2-turn conversational workflow in the cloud computer: binary .pptx + .m4a -> inspect_deck -> ask_owner -> synthesize_deck_article -> post_article deliverable with bafkrei slide blobs", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({});
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const quota = memoryQuota(() => 500_000);
  const { meter } = quota.register(agentMeter(cfg));

  const pptxBytes = buildSamplePptx();
  let agentTurnStep = 0;
  let sawSynthesisDirection = "";

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://api.groq.com/openai/v1/audio/transcriptions") {
      return new Response(
        JSON.stringify({
          segments: [
            { start: 0.0, end: 3.0, text: "Can everyone hear me okay? Testing one two." },
            {
              start: 4.0,
              end: 24.0,
              text: "Um, our two-round pipelined BFT protocol reaches finality in 380 milliseconds without leader timeout stalls.",
            },
            {
              start: 26.0,
              end: 55.0,
              text: "By decoupling optimistic DAG data transport from consensus ordering, erasure-coded chunks saturate global WAN links.",
            },
            {
              start: 58.0,
              end: 88.0,
              text: "Across 128 validators on five continents, median commit latency stayed at 380ms while sustaining 140,000 transactions per second.",
            },
          ],
        }),
        { status: 200 },
      );
    }

    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
    const messages = (body.messages as Array<{ role: string; content: string; tool_call_id?: string }>) ?? [];

    if (!hasTools) {
      const promptText = messages.map((m) => m.content).join("\n");
      sawSynthesisDirection = promptText;
      return new Response(
        JSON.stringify({
          model: "anthropic/claude-opus-4.6",
          usage: { total_tokens: 900 },
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  title: "Sub-Second BFT at Global Scale: Pipelined Quorums and Optimistic DAG Transport",
                  lead: "Decoupling erasure-coded DAG dissemination from two-round quorum finality sustains 140,000 tx/s at 380 ms median latency across 128 global validators.",
                  hookTweet:
                    "How do 128 validators across 5 continents finalize 140k tx/s in 380ms? Separate DAG transport from two-round BFT quorums.",
                  flips: [
                    { t: 4_000, page: 1 },
                    { t: 26_000, page: 2 },
                    { t: 58_000, page: 3 },
                  ],
                  chapters: [
                    {
                      slide: 1,
                      t: 4_000,
                      heading: "Two-Round Pipelined Quorum Finality",
                      caption: "Slide 1 — Two-round BFT quorum pipeline",
                      paragraphs: [
                        "Traditional leader-driven consensus stalls on network jitter. The two-round pipelined BFT design eliminates leader timeout bottlenecks and commits blocks in two WAN hops.",
                      ],
                      quote: "Our two-round pipelined BFT protocol reaches finality in 380 milliseconds without leader timeout stalls.",
                    },
                    {
                      slide: 2,
                      t: 26_000,
                      heading: "Decoupled Optimistic DAG Dissemination",
                      caption: "Slide 2 — Erasure-coded DAG transport architecture",
                      paragraphs: [
                        "Separating bulk transaction transport from consensus ordering lets validators stream erasure-coded chunks continuously across WAN links while ordering metadata remains compact.",
                      ],
                    },
                    {
                      slide: 3,
                      t: 58_000,
                      heading: "128-Validator Global WAN Benchmarks",
                      caption: "Slide 3 — Global validator latency and throughput table",
                      paragraphs: [
                        "In a 128-validator deployment spanning five continents, median commit latency held steady at 380 ms while sustaining 140,000 transactions per second.",
                      ],
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    }

    agentTurnStep += 1;
    if (agentTurnStep === 1) {
      const toolNames = (body.tools as Array<{ function: { name: string } }>).map((t) => t.function.name);
      expect(toolNames).toContain("pol_inspect_deck");
      expect(toolNames).toContain("pol_transcribe_audio");
      expect(toolNames).toContain("pol_synthesize_deck_article");

      return new Response(
        JSON.stringify({
          model: "anthropic/claude-opus-4.6",
          usage: { total_tokens: 400 },
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: "",
                tool_calls: [
                  {
                    id: "call_inspect_1",
                    type: "function",
                    function: {
                      name: "inspect_deck",
                      arguments: JSON.stringify({ path: "/workspace/inputs/consensus-talk.pptx" }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }

    if (agentTurnStep === 2) {
      const inspectMsg = messages.find((m) => m.role === "tool" && m.tool_call_id === "call_inspect_1");
      expect(inspectMsg?.content).toContain("Sub-Second BFT Finality");
      return new Response(
        JSON.stringify({
          model: "anthropic/claude-opus-4.6",
          usage: { total_tokens: 350 },
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: "",
                tool_calls: [
                  {
                    id: "call_ask_1",
                    type: "function",
                    function: {
                      name: "ask_owner",
                      arguments: JSON.stringify({
                        prompt:
                          "I extracted 3 slides (including the DAG diagram and 128-node benchmark table). Which editorial angle should lead the article?",
                        options: ["Systems deep-dive: protocol mechanics & 380ms WAN benchmarks", "High-level executive overview"],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }

    if (agentTurnStep === 3) {
      const ownerDirection = (messages.at(-1)?.content ?? "").replace("Owner answered your question: ", "");
      return new Response(
        JSON.stringify({
          model: "anthropic/claude-opus-4.6",
          usage: { total_tokens: 500 },
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                content: "",
                tool_calls: [
                  {
                    id: "call_synth_1",
                    type: "function",
                    function: {
                      name: "synthesize_deck_article",
                      arguments: JSON.stringify({
                        deckPath: "/workspace/inputs/consensus-talk.pptx",
                        audioPath: "/workspace/inputs/consensus-talk.m4a",
                        direction: String(ownerDirection ?? ""),
                      }),
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }

    return new Response(
      JSON.stringify({
        model: "anthropic/claude-opus-4.6",
        usage: { total_tokens: 220 },
        choices: [
          {
            finish_reason: "stop",
            message: {
              content: "Synthesized the 3-chapter illustrated article with aligned timestamps and slide visuals.",
            },
          },
        ],
      }),
      { status: 200 },
    );
  };

  const hub = new CityServiceHub({
    root: dir,
    city: CITY,
    env: {
      OPENROUTER_API_KEY: "or-key",
      GROQ_API_KEY: "gq-key",
    },
    fetcher: fakeFetch,
  });
  hub.saveRoutes({
    ai: {
      main: { provider: "openrouter", model: "anthropic/claude-opus-4.6" },
      fallbacks: [],
      writing: { provider: "openrouter", model: "anthropic/claude-opus-4.6" },
    },
    art: { provider: "openrouter", model: "google/gemini-2.5-flash-image" },
    stt: { provider: "groq", model: "whisper-large-v3-turbo" },
    customProviders: [],
  });

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      hub,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
    }),
  );

  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    keys: new KeyState("or-key"),
    hub,
    meter,
    completer: {
      provider: "Mock",
      model: "unused",
      chat: async () => ({ text: "unused", model: "unused", tokens: 1, cut: false }),
    },
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: (_asker, who) => who === "anyone" || who === "resident" || who === "curator",
    now: () => 50_000,
  });
  vm.attach(gate);

  try {
    const started = await provider.call(
      "start",
      {
        role: "editor",
        ask: "Turn this keynote recording and slide deck into an illustrated article.",
        attachments: [
          {
            name: "consensus-talk.pptx",
            mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            base64: Buffer.from(pptxBytes).toString("base64"),
          },
          {
            name: "consensus-talk.m4a",
            mime: "audio/mp4",
            base64: Buffer.from(SAMPLE_M4A).toString("base64"),
          },
        ],
      },
      { asker: CURATOR, to: CITY },
    );

    const jobId = String(started.job);
    let snap = await provider.call("get", { job: jobId }, { asker: CURATOR, to: CITY });
    for (let i = 0; i < 60 && snap.state !== "waiting_approval" && snap.state !== "failed" && snap.state !== "done"; i++) {
      await new Promise((r) => setTimeout(r, 15));
      snap = await provider.call("get", { job: jobId }, { asker: CURATOR, to: CITY });
    }

    expect(snap.state).toBe("waiting_approval");
    const question = asObject(snap.question);
    expect(question?.callId).toBe("call_ask_1");
    expect(String(question?.prompt)).toContain("3 slides");

    await provider.call(
      "approve",
      {
        job: jobId,
        callId: "call_ask_1",
        allow: true,
        input: "Systems deep-dive: emphasize 380ms finality latency, DAG erasure coding, and speaker quotes",
      },
      { asker: CURATOR, to: CITY },
    );

    snap = await provider.call("get", { job: jobId }, { asker: CURATOR, to: CITY });
    for (let i = 0; i < 60 && snap.state !== "done" && snap.state !== "failed"; i++) {
      await new Promise((r) => setTimeout(r, 15));
      snap = await provider.call("get", { job: jobId }, { asker: CURATOR, to: CITY });
    }

    expect(snap.state).toBe("done");
    expect(sawSynthesisDirection).toContain("Systems deep-dive: emphasize 380ms finality latency");

    const deliverables = asArray(snap.deliverables) ?? [];
    expect(deliverables.length).toBe(1);
    const dlv = asObject(deliverables[0]);
    expect(dlv?.kind).toBe("post_article");
    expect(String(dlv?.title)).toContain("Sub-Second BFT at Global Scale");

    const blobs = asArray(dlv?.blobs) ?? [];
    expect(blobs.length).toBe(3);
    for (const rawBlob of blobs) {
      const b = asObject(rawBlob);
      const cidStr = String(b?.cid ?? "");
      expect(cidStr).toMatch(/^bafkrei/);
      expect(b?.mime).toBe("image/svg+xml");
      expect(Number(b?.size)).toBeGreaterThan(200);
      const storedSvg = Buffer.from(readStoredHostBlob(dir, cidStr)).toString("utf8");
      expect(storedSvg).toContain('viewBox="0 0 1280 720"');
    }
    const slide2Cid = String(asObject(blobs[1])?.cid ?? "");
    expect(Buffer.from(readStoredHostBlob(dir, slide2Cid)).toString("utf8")).toContain("data:image/png;base64,");

    const articleBody = asObject(JSON.parse(String(dlv?.body ?? "{}")));
    expect(articleBody?.hookTweet).toContain("380ms");
    const blocks = (asArray(articleBody?.blocks) ?? []).map((b) => asObject(b));
    const headings = blocks.filter((b) => b?.kind === "heading");
    const images = blocks.filter((b) => b?.kind === "image");
    const paragraphs = blocks.filter((b) => b?.kind === "paragraph");
    const quotes = blocks.filter((b) => b?.kind === "quote");

    expect(headings.length).toBe(3);
    expect(images.length).toBe(3);
    expect(paragraphs.length).toBe(3);
    expect(quotes.length).toBe(1);
    expect(images[1]?.cid).toBe(slide2Cid);
    expect(images[1]?.mime).toBe("image/svg+xml");
    expect(String(paragraphs[0]?.text)).not.toMatch(/Can everyone hear me/i);

    const events = asArray(snap.events) ?? [];
    const synthResultEv = events
      .map((ev) => asObject(ev))
      .find((ev) => ev?.kind === "tool_result" && String(ev.data).includes("arcArticle"));
    const synthData = asObject(JSON.parse(String(synthResultEv?.data ?? "{}")));
    const arcArticle = asObject(asObject(synthData?.result)?.arcArticle);
    const arcCid = String(arcArticle?.cid ?? "");
    expect(arcCid).toMatch(/^bafkrei/);
    const roundTrippedArc = readDeckArticle(readStoredHostBlob(dir, arcCid));
    expect(roundTrippedArc?.sections.length).toBe(3);
    expect(roundTrippedArc?.sections[1]?.slide).toBe(2);
  } finally {
    runner.dispose();
    store.close();
    storage.close();
  }
});

test("deterministic synthesizeDeckArticle fallback + deliver_draft promotion and bot handoff attachment forwarding", async () => {
  const dir = makeTempDir();
  const storage = new Storage(dir);
  const store = new AgentStore(agentDbPath(dir));
  const cfg = Config({});
  const vm = createPiVm(join(dir, "vms"));
  const sandbox = vm.sandbox();
  const quota = memoryQuota(() => 500_000);
  const { meter } = quota.register(agentMeter(cfg));

  const attachments = new HostAttachmentStore(dir);
  attachments.stageFiles("job_det", [
    { path: "inputs/deck.pptx", bytes: buildSamplePptx() },
    {
      path: "inputs/captions.srt",
      bytes: utf8Bytes(
        [
          "1",
          "00:00:01,000 --> 00:00:03,000",
          "Can everyone hear me?",
          "",
          "2",
          "00:00:05,000 --> 00:00:20,000",
          "Um, our two-round pipelined quorum certificates reach finality in 380ms.",
          "",
          "3",
          "00:00:25,000 --> 00:00:45,000",
          "Well, optimistic DAG transport saturates WAN bandwidth with erasure-coded chunks.",
          "",
          "4",
          "00:00:50,000 --> 00:01:10,000",
          "Benchmark results across 128 nodes sustain 140,000 tx/s at 380 ms p50.",
        ].join("\n"),
      ),
    },
  ]);

  const fallbackRes = await synthesizeDeckArticle({
    jobId: "job_det",
    deckPath: "/workspace/inputs/deck.pptx",
    transcriptPath: "/workspace/inputs/captions.srt",
    direction: "Highlight validator throughput",
    attachments,
    keepBlob: (bytes) => {
      const cid = Cid.of(RAW, bytes);
      const target = join(dir, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes);
      return { cid: cid.toString(), size: bytes.byteLength };
    },
    callModel: async () => {
      throw new Error("model temporarily unavailable");
    },
  });

  expect(fallbackRes.ok).toBe(true);
  expect(fallbackRes.arcArticle.sections.length).toBeGreaterThanOrEqual(2);
  expect(fallbackRes.deliverable?.kind).toBe("post_article");
  expect(fallbackRes.deliverable?.blobs?.length).toBeGreaterThanOrEqual(2);
  const allParaText = fallbackRes.arcArticle.sections.flatMap((s) => s.paragraphs).join(" ");
  expect(allParaText).not.toMatch(/\bUm,\b/);
  expect(allParaText).not.toMatch(/Can everyone hear me/i);

  const tools = new ToolRegistry(
    createBuiltinTools({
      storage,
      store,
      attachments,
      getSandbox: () => sandbox,
      sandboxTimeoutMs: cfg.sandboxTimeoutMs,
    }),
    undefined,
    attachments,
  );

  let intakeCalls = 0;
  let editorCalls = 0;
  const { provider, runner, gate } = agentProvider({
    config: cfg,
    city: CITY,
    store,
    storage,
    tools,
    attachments,
    keys: new KeyState("mock-key"),
    meter,
    completer: {
      provider: "Mock",
      model: "mock-1",
      chat: async (req) => {
        const sys = req.messages[0]?.content ?? "";
        if (sys.includes("Active Demos bot identifier: intake-bot.")) {
          intakeCalls += 1;
          if (intakeCalls === 1) {
            return {
              text: "",
              model: "mock-1",
              tokens: 50,
              cut: false,
              calls: [
                {
                  id: "call_handoff",
                  type: "function",
                  function: {
                    name: "handoff_to_bot",
                    arguments: JSON.stringify({
                      toBot: "editor-bot",
                      toRole: "editor",
                      summary: "Staged diagram and deck ready",
                      ask: "Promote inputs/figure.png and reference external slide CID in post_article",
                      includeWorkspace: true,
                    }),
                  },
                },
              ],
            };
          }
          return { text: "Handed off.", model: "mock-1", tokens: 20, cut: false };
        }
        editorCalls += 1;
        if (editorCalls === 1) {
          expect(sys).toContain("/workspace/inputs/figure.png");
          const preMintedCid = fallbackRes.deck.slides[0]?.slideCid ?? "";
          return {
            text: "",
            model: "mock-1",
            tokens: 80,
            cut: false,
            calls: [
              {
                id: "call_deliver",
                type: "function",
                function: {
                  name: "deliver_draft",
                  arguments: JSON.stringify({
                    kind: "post_article",
                    title: "Promoted Draft",
                    summary: "Promoted staged PNG and inline slide CID",
                    files: [{ path: "/workspace/inputs/figure.png", alt: "Architecture PNG" }],
                    body: {
                      title: "Promoted Draft",
                      lead: "Promotion verification.",
                      blocks: [
                        { kind: "heading", text: "01 Visuals" },
                        { kind: "image", mediaPath: "/workspace/inputs/figure.png", caption: "Promoted figure" },
                        { kind: "image", cid: preMintedCid, mime: "image/svg+xml", slide: 1, caption: "Slide 1 Card" },
                        { kind: "paragraph", text: "Body paragraph." },
                      ],
                    },
                  }),
                },
              },
            ],
          };
        }
        return { text: "Delivered.", model: "mock-1", tokens: 20, cut: false };
      },
    },
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    is: () => true,
    now: () => 60_000,
  });
  vm.attach(gate);

  try {
    const first = await provider.call(
      "start",
      {
        bot: "intake-bot",
        ask: "Intake figure and hand off to editor-bot.",
        attachments: [{ name: "figure.png", mime: "image/png", base64: Buffer.from(SAMPLE_PNG).toString("base64") }],
      },
      { asker: CURATOR, to: CITY },
    );

    await runner.drain();
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 15));
      await runner.drain();
      const list = store.listJobsForOwner(CITY, CURATOR, 10, "editor-bot");
      if (list[0]?.state === "done" || list[0]?.state === "failed") break;
    }

    expect(String(first.job)).toBeTruthy();
    const editorJobs = store.listJobsForOwner(CITY, CURATOR, 10, "editor-bot");
    expect(editorJobs.length).toBe(1);
    expect(editorJobs[0]?.state).toBe("done");
    const dlv = editorJobs[0]?.deliverables[0];
    expect(dlv?.kind).toBe("post_article");
    expect(dlv?.blobs?.length).toBe(2);
    expect(dlv?.blobs?.[0]?.mime).toBe("image/png");
    expect(dlv?.blobs?.[1]?.cid).toBe(fallbackRes.deck.slides[0]?.slideCid);
    expect(dlv?.blobs?.[1]?.mime).toBe("image/svg+xml");
  } finally {
    runner.dispose();
    store.close();
    storage.close();
  }
});
