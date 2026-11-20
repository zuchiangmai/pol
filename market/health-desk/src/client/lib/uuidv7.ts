/* UUIDv7（RFC 9562）。小写规范串，按字符串比较即按时间有序。
   同一毫秒内用 12 位 rand_a 做单调计数，所以同一个生成器后生成的一定更大。生成器归它的主人（界面插件），不是模块的。 */

export interface UuidDeps {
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
      seq = (((r[0] ?? 0) << 8) | (r[1] ?? 0)) & 0x7ff; /* 起点随机，高位留空给同毫秒内的计数 */
    } else {
      /* 时钟没前进（或回拨）：沿用上一个毫秒，计数加一 */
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
    tail[0] = ((tail[0] ?? 0) & 0x3f) | 0x80; /* variant 10 */
    const msHex = ms.toString(16).padStart(12, "0");
    const s = hex(tail);
    return `${msHex.slice(0, 8)}-${msHex.slice(8)}-7${seq.toString(16).padStart(3, "0")}-${s.slice(0, 4)}-${s.slice(4)}`;
  };
}
