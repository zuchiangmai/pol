interface UuidDeps {
  readonly now?: () => number;
  readonly random?: (n: number) => Uint8Array;
}

const rand = (n: number): Uint8Array => globalThis.crypto.getRandomValues(new Uint8Array(n));
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

/** A generator of UUIDv7s, each greater than the one before. */
export function uuidv7Maker(deps: UuidDeps = {}): () => string {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? rand;
  let lastMs = -1;
  let lastSeq = 0;
  return () => {
    let ms = Math.floor(now());
    let seq: number;
    if (ms > lastMs) {
      const r = random(2);
      seq = (((r[0] ?? 0) << 8) | (r[1] ?? 0)) & 0x7ff;
    } else {
      ms = lastMs;
      seq = lastSeq + 1;
      if (seq > 0xfff) {
        ms += 1;
        seq = 0;
      }
    }
    lastMs = ms;
    lastSeq = seq;
    const tail = random(8);
    tail[0] = ((tail[0] ?? 0) & 0x3f) | 0x80;
    const msHex = ms.toString(16).padStart(12, "0");
    const s = hex(tail);
    return `${msHex.slice(0, 8)}-${msHex.slice(8)}-7${seq.toString(16).padStart(3, "0")}-${s.slice(0, 4)}-${s.slice(4)}`;
  };
}
