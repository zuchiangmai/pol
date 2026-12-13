import { deflateRawSync, deflateSync } from "node:zlib";
export const SAMPLE_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf,
  0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

const SAMPLE_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

export const SAMPLE_M4A = new Uint8Array([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x00, 0x00, 0x4d, 0x34, 0x41, 0x20, 0x6d, 0x70, 0x34,
  0x32, 0x00, 0x00, 0x00, 0x08, 0x6d, 0x64, 0x61, 0x74, 0x01, 0x02, 0x03, 0x04,
]);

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

export function utf8Bytes(xml: string): Uint8Array {
  return new Uint8Array(Buffer.from(xml, "utf8"));
}

export function buildSamplePptx(): Uint8Array {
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
    '<p:sp><p:txBody><a:p><a:pPr algn="ctr"><a:buNone/></a:pPr><a:r><a:t>Network</a:t></a:r></a:p>',
    '<a:p><a:pPr algn="ctr"><a:buNone/></a:pPr><a:r><a:t>Delay</a:t></a:r></a:p></p:txBody></p:sp>',
    '<p:sp><p:txBody><a:p><a:pPr algn="ctr"><a:buChar char="*"/></a:pPr><a:r><a:t>Boston</a:t></a:r></a:p>',
    '<a:p><a:pPr algn="ctr"><a:buChar char="*"/></a:pPr><a:r><a:t>Berlin</a:t></a:r></a:p></p:txBody></p:sp>',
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

export function buildSamplePdf(): Uint8Array {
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
