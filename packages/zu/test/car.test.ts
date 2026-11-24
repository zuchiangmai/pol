import { describe, expect, it } from "vitest";
import {
  CarError,
  Cid,
  concat,
  DRISL,
  decode,
  decodeVarint,
  encode,
  encodeVarint,
  RAW,
  readCar,
  utf8,
  writeCar,
  writeCarChunks,
} from "../src/index.ts";

describe("DASL CAR v1", () => {
  it("encodes and decodes minimal unsigned LEB128 varints", () => {
    for (const n of [0, 1, 127, 128, 255, 300, 16_384, 1_048_576, 9_007_199_254_740_991]) {
      const encoded = encodeVarint(n);
      const { value, next } = decodeVarint(encoded, 0);
      expect(value).toBe(n);
      expect(next).toBe(encoded.length);
    }
    // Overlong varint (0 encoded in 2 bytes: 0x80 0x00) is rejected.
    expect(() => decodeVarint(Uint8Array.of(0x80, 0x00), 0)).toThrow(CarError);
    expect(() => encodeVarint(-1)).toThrow(CarError);
  });

  it("round-trips DRISL nodes and RAW blobs with root CIDs", () => {
    const rawBytes = utf8("hello portable pod blob");
    const rawCid = Cid.of(RAW, rawBytes);
    const nodeBytes = encode({ $type: "pol/pod", v: 1, file: rawCid, count: 42 });
    const nodeCid = Cid.of(DRISL, nodeBytes);

    const chunks = writeCarChunks(
      [nodeCid],
      [
        { cid: nodeCid, bytes: nodeBytes },
        { cid: rawCid, bytes: rawBytes },
      ],
    );
    expect(chunks.length).toBeGreaterThan(2);

    const car = writeCar(
      [nodeCid],
      [
        { cid: nodeCid, bytes: nodeBytes },
        { cid: rawCid, bytes: rawBytes },
      ],
    );
    const parsed = readCar(car);
    expect(parsed.roots.map((c) => c.toString())).toEqual([nodeCid.toString()]);
    expect(parsed.blocks).toHaveLength(2);
    const first = parsed.blocks[0];
    expect(first?.cid.equals(nodeCid)).toBe(true);
    expect(decode(first?.bytes ?? new Uint8Array())).toEqual({ $type: "pol/pod", v: 1, file: rawCid, count: 42 });
    expect(parsed.blocks[1]?.cid.equals(rawCid)).toBe(true);
    expect(parsed.blocks[1]?.bytes).toEqual(rawBytes);
  });

  it("rejects tampered block bytes, non-canonical DRISL, bad headers, and truncated sections", () => {
    const rawBytes = Uint8Array.of(1, 2, 3, 4);
    const rawCid = Cid.of(RAW, rawBytes);
    // Writing mismatched bytes throws immediately.
    expect(() => writeCar([], [{ cid: rawCid, bytes: Uint8Array.of(1, 2, 3, 9) }])).toThrow(CarError);

    const valid = writeCar([rawCid], [{ cid: rawCid, bytes: rawBytes }]);
    const tampered = valid.slice();
    tampered[tampered.length - 1] = (tampered[tampered.length - 1] ?? 0) ^ 0xff;
    expect(() => readCar(tampered)).toThrow(CarError);
    expect(() => readCar(valid.subarray(0, valid.length - 2))).toThrow(CarError);

    // Non-canonical CBOR (map keys out of order: "bb" before "a") with matching SHA-256 CID must still fail DRISL check.
    const nonCanonical = Uint8Array.of(0xa2, 0x62, 0x62, 0x62, 0x01, 0x61, 0x61, 0x02);
    const badDrislCid = Cid.of(DRISL, nonCanonical);
    const headerBytes = encode({ version: 1, roots: [] });
    const crafted = concat(
      encodeVarint(headerBytes.length),
      headerBytes,
      encodeVarint(badDrislCid.bytes.length + nonCanonical.length),
      badDrislCid.bytes,
      nonCanonical,
    );
    expect(() => readCar(crafted)).toThrow(CarError);

    // Header with version !== 1
    const badHeader = encode({ version: 2, roots: [] });
    expect(() => readCar(concat(encodeVarint(badHeader.length), badHeader))).toThrow(CarError);
  });
});
