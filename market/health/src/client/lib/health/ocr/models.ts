/* OCR 模型的下载与核对（需求 5.2、开发指导 2.7 第 2 条）：
   模型不进构建、不进 public/。运行时从后端 GET <base>/h/1/models/<sha256> 取，大小和 SHA-256 写死在这里，下载后核对，不对就丢弃、不存、不用。
   核对过的存进 Cache（health-models-v1；名字不以 sibian- 开头，service worker 的 activate 不会清它）。
   换模型 = 改这里的指纹再发一版；后端和这里的清单要一致（后端 models.json）。不放界面文字。 */

export interface ModelFile {
  name: string;
  sha256: string;
  bytes: number;
}

export const OCR_MODELS: { det: ModelFile; rec: ModelFile; dict: ModelFile } = {
  det: { name: "ppocrv5_det.onnx", sha256: "1eb7b4f7ab657ebd1c66d5f79bca7497f29768a2e3c15e52daecbba1a8e4a039", bytes: 4_826_518 },
  rec: { name: "ppocrv5_rec.onnx", sha256: "243a0f06d826761323e9045e9b113ab2c191c3aa50565585e628300b8eda0224", bytes: 16_562_373 },
  dict: { name: "ppocrv5_dict.txt", sha256: "d1979e9f794c464c0d2e0b70a7fe14dd978e9dc644c0e71f14158cdf8342af1b", bytes: 74_012 },
};
export const OCR_TOTAL_BYTES = OCR_MODELS.det.bytes + OCR_MODELS.rec.bytes + OCR_MODELS.dict.bytes;

/** 给化验单项目找指标候选的向量模型（multilingual-e5-small，int8，MIT）和它的分词器；下载共约 135 MB，只下一次 */
export const EMBED_FILES: { model: ModelFile; tokenizer: ModelFile; tokenizerConfig: ModelFile } = {
  model: { name: "e5_model_int8.onnx", sha256: "4d24e2bc01a447951524466ef533e52944bf48509e6552810bcee1a2711cb02c", bytes: 118_054_593 },
  tokenizer: { name: "e5_tokenizer.json", sha256: "0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39", bytes: 17_082_730 },
  tokenizerConfig: {
    name: "e5_tokenizer_config.json",
    sha256: "a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b",
    bytes: 443,
  },
};
export const EMBED_TOTAL_BYTES = EMBED_FILES.model.bytes + EMBED_FILES.tokenizer.bytes + EMBED_FILES.tokenizerConfig.bytes;

export class ModelError extends Error {
  code: "network" | "integrity" | "store";
  file: string;
  constructor(code: "network" | "integrity" | "store", file: string) {
    super(`${code}: ${file}`);
    this.code = code;
    this.file = file;
    this.name = "ModelError";
  }
}

export interface ModelStore {
  has(sha: string): Promise<boolean>;
  get(sha: string): Promise<Uint8Array | null>;
  put(sha: string, bytes: Uint8Array): Promise<void>;
}

const CACHE = "health-models-v1";
const keyOf = (sha: string) => `https://health-models.invalid/${sha}`;

/** 浏览器的 Cache 存储（主线程和 worker 里都有） */
export function cacheStore(open: () => Promise<Cache> = () => caches.open(CACHE)): ModelStore {
  return {
    async has(sha) {
      return !!(await (await open()).match(keyOf(sha)));
    },
    async get(sha) {
      const r = await (await open()).match(keyOf(sha));
      return r ? new Uint8Array(await r.arrayBuffer()) : null;
    },
    async put(sha, bytes) {
      await (await open()).put(
        keyOf(sha),
        new Response(bytes as BufferSource, { headers: { "content-type": "application/octet-stream" } }),
      );
    },
  };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 识别和匹配用的全部文件（OCR 三个 + 向量模型三个） */
export const ALL_MODEL_FILES: ModelFile[] = [...Object.values(OCR_MODELS), ...Object.values(EMBED_FILES)];
export const ALL_MODEL_BYTES = OCR_TOTAL_BYTES + EMBED_TOTAL_BYTES;

/** 这些文件都已经存好了吗（决定要不要先问用户「下载 156 MB」） */
export async function modelsCached(store: ModelStore, files: readonly ModelFile[] = ALL_MODEL_FILES): Promise<boolean> {
  try {
    const have = await Promise.all(files.map((m) => store.has(m.sha256)));
    return have.every(Boolean);
  } catch {
    return false;
  }
}

async function download(f: ModelFile, base: string, fetcher: typeof fetch, onBytes: (n: number) => void): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetcher(`${base}/h/1/models/${f.sha256}`);
  } catch {
    throw new ModelError("network", f.name);
  }
  if (!res.ok) throw new ModelError("network", f.name);
  const out = new Uint8Array(f.bytes);
  let n = 0;
  try {
    const reader = res.body?.getReader();
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (n + value.length > f.bytes) throw new ModelError("integrity", f.name);
        out.set(value, n);
        n += value.length;
        onBytes(value.length);
      }
    } else {
      const all = new Uint8Array(await res.arrayBuffer());
      if (all.length > f.bytes) throw new ModelError("integrity", f.name);
      out.set(all);
      n = all.length;
      onBytes(n);
    }
  } catch (e) {
    throw e instanceof ModelError ? e : new ModelError("network", f.name);
  }
  if (n !== f.bytes || (await sha256Hex(out)) !== f.sha256) throw new ModelError("integrity", f.name);
  return out;
}

export interface LoadOptions {
  base: string;
  fetch?: typeof fetch;
  store: ModelStore;
  /** 已下载的字节数 / 总字节数（只算要下载的） */
  onProgress?: (done: number, total: number) => void;
}

/** 取齐这些文件：存着的先核对再用（存储被动过会重新下载），没有的下载、核对、存好。 */
export async function loadFiles(files: readonly ModelFile[], o: LoadOptions): Promise<Record<string, Uint8Array>> {
  const fetcher = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const got: Record<string, Uint8Array> = {};
  const need: ModelFile[] = [];
  for (const f of files) {
    let bytes: Uint8Array | null = null;
    try {
      bytes = await o.store.get(f.sha256);
    } catch {
      bytes = null;
    }
    if (bytes && bytes.length === f.bytes && (await sha256Hex(bytes)) === f.sha256) got[f.name] = bytes;
    else need.push(f);
  }
  const total = need.reduce((s, f) => s + f.bytes, 0);
  let done = 0;
  for (const f of need) {
    const bytes = await download(f, o.base.replace(/\/+$/, ""), fetcher, (n) => {
      done += n;
      o.onProgress?.(done, total);
    });
    try {
      await o.store.put(f.sha256, bytes);
    } catch {
      /* 存不下（配额、无痕模式）：这一次照用，下次再下载 */
    }
    got[f.name] = bytes;
  }
  return got;
}

export async function loadModels(o: LoadOptions): Promise<{ det: Uint8Array; rec: Uint8Array; dict: string }> {
  const got = await loadFiles(Object.values(OCR_MODELS), o);
  return {
    det: got[OCR_MODELS.det.name] as Uint8Array,
    rec: got[OCR_MODELS.rec.name] as Uint8Array,
    dict: new TextDecoder().decode(got[OCR_MODELS.dict.name]),
  };
}

/** 向量模型和分词器（给化验单项目找指标候选用） */
export async function loadEmbedModels(
  o: LoadOptions,
): Promise<{ model: Uint8Array; tokenizer: Record<string, unknown>; tokenizerConfig: Record<string, unknown> }> {
  const got = await loadFiles(Object.values(EMBED_FILES), o);
  const json = (f: ModelFile) => JSON.parse(new TextDecoder().decode(got[f.name])) as Record<string, unknown>;
  return {
    model: got[EMBED_FILES.model.name] as Uint8Array,
    tokenizer: json(EMBED_FILES.tokenizer),
    tokenizerConfig: json(EMBED_FILES.tokenizerConfig),
  };
}
