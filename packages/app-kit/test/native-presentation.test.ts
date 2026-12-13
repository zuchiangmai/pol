import { buildIwa, encodeMessageField, encodeStringField, encodeVarintField } from "@mdgate/iwork-common";
import { zipSync } from "fflate";
import { expect, test } from "vitest";
import { presentationBinary, readPresentationPages } from "../src/kinds/presentation.ts";

function keynoteFixture() {
  const ref = (field: number, id: number) => encodeMessageField(field, encodeVarintField(1, id));
  const obj = (id: number, type: number, data: number[]) => ({ id, type, payload: Uint8Array.from(data) });
  return zipSync({
    "Index/Document.iwa": buildIwa([
      obj(1, 1, ref(2, 2)),
      obj(2, 2, ref(3, 3)),
      obj(3, 4, ref(2, 4)),
      obj(4, 5, [...ref(5, 5), ...ref(7, 5), ...ref(27, 7)]),
      obj(5, 7, encodeMessageField(1, ref(2, 6))),
      obj(6, 2001, encodeStringField(3, "Day one")),
      obj(7, 15, ref(1, 8)),
      obj(8, 2001, encodeStringField(3, "Presenter notes")),
    ]),
  });
}

function binaryPpt() {
  const bytes = Buffer.alloc(512 * 19);
  bytes.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const end = 0xfffffffe;
  bytes.writeUInt16LE(3, 26);
  bytes.writeUInt16LE(0xfffe, 28);
  bytes.writeUInt16LE(9, 30);
  bytes.writeUInt16LE(6, 32);
  bytes.writeUInt32LE(1, 44);
  bytes.writeUInt32LE(1, 48);
  bytes.writeUInt32LE(4096, 56);
  bytes.writeUInt32LE(end, 60);
  bytes.writeUInt32LE(end, 68);
  bytes.fill(0xff, 80, 1024);
  bytes.writeUInt32LE(0xfffffffd, 512);
  bytes.writeUInt32LE(end, 516);
  for (let id = 2; id < 18; id++) bytes.writeUInt32LE(id === 9 || id === 17 ? end : id + 1, 512 + 4 * id);
  const entry = (n: number, name: string, start: number) => {
    const off = 1024 + n * 128;
    const len = bytes.write(`${name}\0`, off, "utf16le");
    bytes.writeUInt16LE(len, off + 64);
    bytes[off + 66] = n ? 2 : 5;
    bytes[off + 67] = 1;
    bytes.fill(0xff, off + 68, off + 80);
    if (n === 0) bytes.writeUInt32LE(1, off + 76);
    if (n === 1) bytes.writeUInt32LE(2, off + 72);
    bytes.writeUInt32LE(start, off + 116);
    bytes.writeUInt32LE(n ? 4096 : 0, off + 120);
  };
  entry(0, "Root Entry", end);
  entry(1, "Current User", 2);
  entry(2, "PowerPoint Document", 10);
  const record = (kind: number, body: Buffer, tag = 0) => {
    const header = Buffer.alloc(8);
    header.writeUInt16LE(tag);
    header.writeUInt16LE(kind, 2);
    header.writeUInt32LE(body.length, 4);
    return Buffer.concat([header, body]);
  };
  const words = (...values: number[]) => {
    const b = Buffer.alloc(values.length * 4);
    for (const [i, v] of values.entries()) b.writeUInt32LE(v, i * 4);
    return b;
  };
  const ref = (id: number) => record(1011, words(id, 0, 0, 256, 0));
  const slides = record(4080, Buffer.concat([ref(2), record(4008, Buffer.from("Text from outline"))]), 15);
  const notes = record(4080, ref(3), 47);
  const doc = record(1000, Buffer.concat([slides, notes]), 15);
  const slide = record(1006, record(4000, Buffer.from("Day 一", "utf16le")), 15);
  const note = record(1008, Buffer.concat([record(1009, words(256)), record(4008, Buffer.from("Speaker only"))]), 15);
  const deleted = record(1006, record(4008, Buffer.from("Deleted slide")), 15);
  const persist = record(6002, words((3 << 20) | 1, 0, doc.length, doc.length + slide.length));
  const offset = doc.length + slide.length + note.length + deleted.length;
  const edit = record(4085, words(0, 0, 0, offset, 1, 4, 0));
  bytes.writeUInt32LE(0xe391c05f, 1536 + 12);
  bytes.writeUInt32LE(offset + persist.length, 1536 + 16);
  bytes.set(Buffer.concat([doc, slide, note, deleted, persist, edit]), 11 * 512);
  return bytes;
}

test("modern Keynote reads nested text placeholders and keeps presenter notes separate", async () => {
  const bytes = keynoteFixture();
  expect(presentationBinary(bytes)).toBe("key");
  expect(await readPresentationPages(bytes, "key")).toEqual([{ lines: ["Day one"], notes: "Presenter notes" }]);
});

test("PowerPoint reads the current slide and outline in order, excluding deleted text and separating notes", async () => {
  const bytes = binaryPpt();
  expect(presentationBinary(bytes)).toBe("ppt");
  expect(await readPresentationPages(bytes, "ppt")).toEqual([{ lines: ["Day 一", "Text from outline"], notes: "Speaker only" }]);
  bytes.writeUInt32LE(0, 1536 + 12);
  await expect(readPresentationPages(bytes, "ppt")).rejects.toThrow();
});

test("unrelated ZIP files, raw keys and corrupt indexes are never mistaken for readable slides", async () => {
  expect(presentationBinary(zipSync({ "word/document.xml": new Uint8Array() }))).toBeUndefined();
  expect(presentationBinary(new TextEncoder().encode("unknown key data"))).toBeUndefined();
  await expect(readPresentationPages(zipSync({ "Index/Document.iwa": new Uint8Array([1, 2, 3]) }), "key")).rejects.toThrow();
});
