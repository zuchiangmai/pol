const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function unbase32(text: string, length: number): Uint8Array | null {
  if (text.length !== Math.ceil((length * 8) / 5)) return null;
  const out = new Uint8Array(length);
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const ch of text) {
    const v = A.indexOf(ch);
    if (v < 0) return null;
    acc = (acc << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out[n++] = (acc >>> (bits - 8)) & 255;
      bits -= 8;
    }
    acc &= (1 << bits) - 1;
  }
  return acc === 0 ? out : null;
}

/** V0.2's decodeIdentity: the UID (lower case) and the public key, or null. */
export function decodeIdentity(text: string): { readonly uid: string; readonly pk: Uint8Array } | null {
  const m = /^SBH1:([0-9A-F]{64}):([A-Z2-7]{52})$/.exec(text);
  if (!m) return null;
  const pk = unbase32(m[2] as string, 32);
  return pk ? { uid: (m[1] as string).toLowerCase(), pk } : null;
}
