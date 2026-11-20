// A data: URL back into bytes and a type. A picture in a draft is kept as one
// (V0.2 lib/site.js dataUrlBytes); the compartment has no atob, so base64 is
// read here.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUE = new Map([...ALPHABET].map((c, i) => [c, i]));

export function fromBase64(text: string): Uint8Array | undefined {
  const clean = text.replace(/=+$/, "");
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let bits = 0;
  let acc = 0;
  let n = 0;
  for (const c of clean) {
    const v = VALUE.get(c);
    if (v === undefined) return undefined;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

export function dataUrlBytes(src: unknown): { readonly type: string; readonly bytes: Uint8Array } | undefined {
  const m = /^data:([^;,]+);base64,(.*)$/.exec(String(src ?? ""));
  if (!m) return undefined;
  const bytes = fromBase64(m[2] ?? "");
  return bytes === undefined ? undefined : { type: m[1] ?? "", bytes };
}
