// V0.2's framing of one thing handed over the channel: four bytes with the
// length of a JSON head, the head (its kind, "file" or "text"; a file's name
// and media type), then the bytes. Devices that run V0.2's page and pol's read
// each other's.

/** What a frame says of what it carries; `name` and `type` as the sender wrote them. */
export interface Head {
  readonly kind: "file" | "text";
  readonly name?: unknown;
  readonly type?: unknown;
}

export function pack(head: Head, body: Uint8Array): Uint8Array {
  const h = new TextEncoder().encode(JSON.stringify(head));
  const out = new Uint8Array(4 + h.length + body.length);
  new DataView(out.buffer).setUint32(0, h.length);
  out.set(h, 4);
  out.set(body, 4 + h.length);
  return out;
}

/** The head and the bytes of a frame; throws on what is not one. */
export function unpack(data: Uint8Array): { readonly head: Head; readonly body: Uint8Array } {
  const n = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(0);
  if (n > data.length - 4) throw new Error("not a frame: its head is longer than it");
  const head = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + n))) as Partial<Head> | null;
  if (head?.kind !== "file" && head?.kind !== "text") throw new Error("not a frame: it carries neither a file nor a text");
  return { head: head as Head, body: data.subarray(4 + n) };
}
