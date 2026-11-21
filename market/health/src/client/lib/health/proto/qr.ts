/* 身份二维码的文本（协议 1）：SBH1:<UID 大写>:<X25519 公钥 base32>。共 122 个字，全在 QR 字母数字模式里。 */

const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32(bytes: Uint8Array): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += A[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += A[(acc << (5 - bits)) & 31];
  return out;
}

/** 严格：只收大写字母表，不带填充，末尾多余的位必须是 0（同一把公钥只有一种写法）。 */
export function unbase32(s: string, length: number): Uint8Array | null {
  if (s.length !== Math.ceil((length * 8) / 5)) return null;
  const out = new Uint8Array(length);
  let acc = 0;
  let bits = 0;
  let n = 0;
  for (const ch of s) {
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

export function encodeIdentity(uid: string, pk: Uint8Array): string {
  if (!/^[0-9a-f]{64}$/.test(uid)) throw new RangeError("uid");
  if (pk.length !== 32) throw new RangeError("pk");
  return `SBH1:${uid.toUpperCase()}:${base32(pk)}`;
}

export function decodeIdentity(text: string): { uid: string; pk: Uint8Array } | null {
  const m = /^SBH1:([0-9A-F]{64}):([A-Z2-7]{52})$/.exec(text);
  if (!m) return null;
  const pk = unbase32(m[2] as string, 32);
  return pk ? { uid: (m[1] as string).toLowerCase(), pk } : null;
}
