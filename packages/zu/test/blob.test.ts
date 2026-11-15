import { describe, expect, test } from "vitest";
import {
  BlobUploadError,
  blobRef,
  blobRefProblem,
  Cid,
  DRISL,
  decode,
  encode,
  findBlobRefs,
  fromJson,
  isBlobRef,
  RAW,
  uploadBlob,
  utf8,
  type Value,
} from "../src/index.ts";

const photo = utf8("not really a photograph");
const ref = blobRef(photo, "image/jpeg");

describe("the shape of a blob reference", () => {
  test("blobRef makes one: the raw CID of the bytes, the mime, the size", () => {
    expect(ref).toEqual({ $type: "blob", ref: Cid.of(RAW, photo), mime: "image/jpeg", size: photo.length });
    expect(isBlobRef(ref)).toBe(true);
    expect(blobRef(photo).mime).toBe("application/octet-stream");
    expect(() => blobRef(photo, "")).toThrow(/mime/);
  });

  test("it survives DRISL and its JSON form", () => {
    expect(isBlobRef(decode(encode(ref)))).toBe(true);
    const json = { $type: "blob", ref: { $link: ref.ref.toString() }, mime: "image/jpeg", size: photo.length };
    expect(isBlobRef(fromJson(json))).toBe(true);
  });

  const cases: [string, Value, RegExp][] = [
    ["not a map", [ref], /not a map/],
    ["another $type", { ...ref, $type: "record" }, /\$type/],
    ["no $type", { ref: ref.ref, mime: "image/jpeg", size: 1 }, /\$type/],
    ["ref as a string", { ...ref, ref: ref.ref.toString() }, /ref is not a link/],
    ["ref to a DRISL block", { ...ref, ref: Cid.of(DRISL, encode({})) }, /raw codec/],
    ["no ref", { $type: "blob", mime: "image/jpeg", size: 1 }, /ref/],
    ["empty mime", { ...ref, mime: "" }, /mime/],
    ["mime not a string", { ...ref, mime: 7 }, /mime/],
    ["negative size", { ...ref, size: -1 }, /size/],
    ["size as a string", { ...ref, size: "24" }, /size/],
    ["no size", { $type: "blob", ref: ref.ref, mime: "image/jpeg" }, /size/],
    ["an extra field", { ...ref, alt: "a cat" }, /alt/],
  ];
  for (const [name, value, why] of cases) {
    test(`not a reference: ${name}`, () => {
      expect(blobRefProblem(value)).toMatch(why);
      expect(isBlobRef(value)).toBe(false);
    });
  }

  test("a size beyond 2^53 and an unknown $ field are still a reference", () => {
    expect(isBlobRef({ ...ref, size: 2n ** 60n })).toBe(true);
    expect(isBlobRef({ ...ref, $later: "ignored" })).toBe(true);
  });
});

describe("finding blob references in a body", () => {
  test("at any depth, in maps and lists, in order", () => {
    const a = blobRef(utf8("a"), "text/plain");
    const b = blobRef(utf8("b"), "image/png");
    const c = blobRef(utf8("c"), "audio/ogg");
    const body = { title: "读书会", cover: a, pages: [{ figure: { image: b } }, [[c]]], count: 3 };
    expect(findBlobRefs(decode(encode(body)))).toEqual([a, b, c]);
  });

  test("malformed references are ignored, and what lies inside them is still searched", () => {
    const a = blobRef(utf8("a"));
    const body = {
      bad: { ...a, mime: "" },
      wrapper: { $type: "blob", ref: "nope", mime: "x/y", size: 1, inner: a },
      drisl: { ...a, ref: Cid.of(DRISL, encode({})) },
    };
    expect(findBlobRefs(body)).toEqual([a]);
  });

  test("a body with none, and values that are not maps", () => {
    expect(findBlobRefs({ n: 1, s: "blob", l: [null, true] })).toEqual([]);
    expect(findBlobRefs(null)).toEqual([]);
  });
});

describe("uploading", () => {
  test("PUT /.well-known/zu-blob/<cid> with the bytes", async () => {
    let seen: Request | undefined;
    const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen = new Request(input, init);
      return new Response(null, { status: 201 });
    }) as typeof fetch;
    expect((await uploadBlob("https://pol.4seas.example", photo, { fetch: fake })).equals(ref.ref)).toBe(true);
    expect(seen?.method).toBe("PUT");
    expect(seen?.url).toBe(`https://pol.4seas.example/.well-known/zu-blob/${ref.ref}`);
    expect(seen?.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await (seen as Request).arrayBuffer())).toEqual(photo);
  });

  test("a refusal is an error that carries the status", async () => {
    const fake = (async () => new Response("no record this host holds refers to this blob\n", { status: 403 })) as typeof fetch;
    const err = await uploadBlob("https://pol.4seas.example", photo, { fetch: fake }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BlobUploadError);
    expect((err as BlobUploadError).status).toBe(403);
    expect((err as BlobUploadError).message).toMatch(/refers to this blob/);
  });
});
