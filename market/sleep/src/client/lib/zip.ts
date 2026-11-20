/* 读 zip：只读、只认存储和 deflate 两种压缩，认 zip64（多年的苹果健康导出解压后能过 4GB）。
   先读尾巴上的中央目录拿到每个文件在哪、多大，要哪个再切那一段、边读边解压（DecompressionStream），整个包不进内存。
   用在睡眠的导入上：苹果健康的 export.zip、Health Connect 的导出包。 */

/** One file in a zip, as its central directory says it: where its local header is, how it is packed, how big. */
export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly csize: number;
  readonly size: number;
  readonly at: number;
}

const u16 = (v: DataView, o: number): number => v.getUint16(o, true);
const u32 = (v: DataView, o: number): number => v.getUint32(o, true);
const u64 = (v: DataView, o: number): number => Number(v.getBigUint64(o, true));
const view = async (blob: Blob, from: number, to: number): Promise<DataView> => new DataView(await blob.slice(from, to).arrayBuffer());

/* 中央目录：每个文件在哪、多大。不是 zip 就抛错 */
export async function entries(blob: Blob): Promise<ZipEntry[]> {
  const tailFrom = Math.max(0, blob.size - 65557);
  const tail = await view(blob, tailFrom, blob.size);
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (u32(tail, i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip");
  let count = u16(tail, end + 10);
  let size = u32(tail, end + 12);
  let start = u32(tail, end + 16);
  /* zip64：尾巴前面 20 个字节是定位器，指向 zip64 的尾记录 */
  if ((count === 0xffff || size === 0xffffffff || start === 0xffffffff) && end >= 20 && u32(tail, end - 20) === 0x07064b50) {
    const at = u64(tail, end - 20 + 8);
    const rec = await view(blob, at, at + 56);
    if (u32(rec, 0) !== 0x06064b50) throw new Error("broken zip64");
    count = u64(rec, 32);
    size = u64(rec, 40);
    start = u64(rec, 48);
  }
  const dir = await view(blob, start, start + size);
  const text = new TextDecoder();
  const out: ZipEntry[] = [];
  for (let p = 0, n = 0; n < count && p + 46 <= dir.byteLength; n++) {
    if (u32(dir, p) !== 0x02014b50) throw new Error("broken zip");
    const method = u16(dir, p + 10);
    const nameLen = u16(dir, p + 28);
    const extraLen = u16(dir, p + 30);
    const noteLen = u16(dir, p + 32);
    let csize = u32(dir, p + 20);
    let usize = u32(dir, p + 24);
    let at = u32(dir, p + 42);
    const name = text.decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen));
    /* zip64 的附加字段：原来写 0xffffffff 的那几样依次放在这里 */
    for (let x = p + 46 + nameLen, stop = x + extraLen; x + 4 <= stop; ) {
      const id = u16(dir, x);
      const len = u16(dir, x + 2);
      if (id === 0x0001) {
        let y = x + 4;
        if (usize === 0xffffffff) {
          usize = u64(dir, y);
          y += 8;
        }
        if (csize === 0xffffffff) {
          csize = u64(dir, y);
          y += 8;
        }
        if (at === 0xffffffff) {
          at = u64(dir, y);
          y += 8;
        }
      }
      x += 4 + len;
    }
    if (!name.endsWith("/")) out.push({ name, method, csize, size: usize, at });
    p += 46 + nameLen + extraLen + noteLen;
  }
  return out;
}

/* 一个文件的内容，解压好的字节流 */
export async function stream(blob: Blob, entry: ZipEntry): Promise<ReadableStream<Uint8Array>> {
  const head = await view(blob, entry.at, entry.at + 30);
  if (u32(head, 0) !== 0x04034b50) throw new Error("broken zip");
  const from = entry.at + 30 + u16(head, 26) + u16(head, 28);
  const raw = blob.slice(from, from + entry.csize).stream() as ReadableStream<Uint8Array>;
  if (entry.method === 0) return raw;
  // The DOM types give a decompressor's writable side BufferSource, which a stream of bytes is.
  if (entry.method === 8) return raw.pipeThrough(new DecompressionStream("deflate-raw") as TransformStream<Uint8Array, Uint8Array>);
  throw new Error("unsupported zip method");
}

/* 一个文件整个读出来（SQLite 要随便跳着读，只能先整个解出来） */
export async function bytes(blob: Blob, entry: ZipEntry, onBytes: (n: number) => void = () => {}): Promise<Uint8Array> {
  const out = new Uint8Array(entry.size);
  let at = 0;
  const reader = (await stream(blob, entry)).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > out.length) throw new Error("broken zip");
    out.set(value, at);
    at += value.length;
    onBytes(at);
  }
  return at === out.length ? out : out.subarray(0, at);
}
