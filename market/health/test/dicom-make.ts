import { SYNTAX } from "../src/client/lib/health/dicom/parse.ts";

const VR: Record<number, string> = {
  524293: "CS",
  524312: "UI",
  524320: "DA",
  524384: "CS",
  528446: "LO",
  2097202: "DS",
  2097207: "DS",
  2097165: "UI",
  2097166: "UI",
  2097171: "IS",
  2621442: "US",
  2621444: "CS",
  2621448: "IS",
  2621456: "US",
  2621457: "US",
  2621488: "DS",
  2621696: "US",
  2621697: "US",
  2621699: "US",
  2625616: "DS",
  2625617: "DS",
  2625618: "DS",
  2625619: "DS",
};

export type Tags = Record<number, string | number | Uint8Array>;

const bytes = (...parts: (Uint8Array | number[])[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const u16 = (v: number) => [v & 255, (v >> 8) & 255];
const u32 = (v: number) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
const tagOf = (t: number) => [...u16(Math.floor(t / 65_536)), ...u16(t % 65_536)];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

function element(tag: number, value: string | number | Uint8Array, implicit: boolean, vr = VR[tag] ?? "LO"): Uint8Array {
  let body = typeof value === "number" ? new Uint8Array(u16(value)) : typeof value === "string" ? new Uint8Array(ascii(value)) : value;
  if (body.length % 2) body = bytes(body, [vr === "UI" ? 0 : 32]);
  return implicit ? bytes(tagOf(tag), u32(body.length), body) : bytes(tagOf(tag), ascii(vr), u16(body.length), body);
}

export function words(values: readonly number[]): Uint8Array {
  return new Uint8Array(values.flatMap((v) => u16(v & 0xffff)));
}

export function wrap(fragments: readonly Uint8Array[]): Uint8Array {
  const item = (b: Uint8Array) => bytes(tagOf(0xfffee000), u32(b.length), b);
  return bytes(item(new Uint8Array()), ...fragments.map((f) => item(f.length % 2 ? bytes(f, [0]) : f)), tagOf(0xfffee0dd), u32(0));
}

export function makeDicom(tags: Tags, pixels: Uint8Array | null, syntax: string = SYNTAX.explicit): Uint8Array<ArrayBuffer> {
  const implicit = syntax === SYNTAX.implicit;
  const raw = implicit || syntax === SYNTAX.explicit;
  const all: Tags = {
    524384: "CT",
    2097165: "1.2.3",
    2097166: "1.2.3.4",
    2621442: 1,
    2621444: "MONOCHROME2",
    2621456: 2,
    2621457: 2,
    2621696: 16,
    2621697: 16,
    2621699: 0,
    ...tags,
  };
  const sorted = Object.entries(all).sort(([a], [b]) => Number(a) - Number(b));
  const tail = !pixels
    ? []
    : implicit
      ? [tagOf(0x7fe00010), u32(pixels.length), pixels]
      : [tagOf(0x7fe00010), ascii("OW"), [0, 0], raw ? u32(pixels.length) : [255, 255, 255, 255], pixels];
  return bytes(
    new Uint8Array(128),
    ascii("DICM"),
    element(0x00020010, syntax, false, "UI"),
    ...sorted.map(([t, v]) => element(Number(t), v, implicit)),
    ...tail,
  ) as Uint8Array<ArrayBuffer>;
}

export function makeLossless(values: readonly number[], rows: number, cols: number, predictor = 1): Uint8Array {
  const be = (v: number) => [(v >> 8) & 255, v & 255];
  let bits = "";
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      const at = (r: number, c: number) => values[r * cols + c] as number;
      const guess =
        x === 0 && y === 0
          ? 32_768
          : y === 0
            ? at(y, x - 1)
            : x === 0
              ? at(y - 1, x)
              : predictor === 1
                ? at(y, x - 1)
                : at(y, x - 1) + at(y - 1, x) - at(y - 1, x - 1);
      let d = (at(y, x) - guess) & 0xffff;
      if (d > 32_768) d -= 65_536;
      const size = d === 32_768 ? 16 : d === 0 ? 0 : 32 - Math.clz32(Math.abs(d));
      bits += size.toString(2).padStart(5, "0");
      if (size && size < 16) bits += (d > 0 ? d : d + (1 << size) - 1).toString(2).padStart(size, "0");
    }
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "1");
  const body: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    const v = Number.parseInt(bits.slice(i, i + 8), 2);
    body.push(v);
    if (v === 255) body.push(0);
  }
  const counts = Array.from({ length: 16 }, (_, i) => (i === 4 ? 17 : 0));
  const symbols = Array.from({ length: 17 }, (_, i) => i);
  return new Uint8Array([
    ...[0xff, 0xd8],
    ...[0xff, 0xc3, 0, 11, 16, ...be(rows), ...be(cols), 1, 1, 0x11, 0],
    ...[0xff, 0xc4, ...be(19 + symbols.length), 0, ...counts, ...symbols],
    ...[0xff, 0xda, 0, 8, 1, 1, 0, predictor, 0, 0],
    ...body,
    ...[0xff, 0xd9],
  ]);
}
