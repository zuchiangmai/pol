const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUE = new Map([...ALPHABET].map((c, i) => [c, i]));

function fromBase64(text: string): Uint8Array | undefined {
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

/** Encodes `bytes` and `mime` into an in-memory `data:<mime>;base64,...` URL safe for `origin="null"` sandboxed previews. */
export function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let out = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < len ? (bytes[i + 1] ?? 0) : 0;
    const b2 = i + 2 < len ? (bytes[i + 2] ?? 0) : 0;
    out += ALPHABET[b0 >> 2];
    out += ALPHABET[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < len ? ALPHABET[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < len ? ALPHABET[b2 & 63] : "=";
  }
  return `data:${mime || "image/png"};base64,${out}`;
}
