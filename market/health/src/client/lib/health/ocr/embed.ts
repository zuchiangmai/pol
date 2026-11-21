/* 本地文字向量（multilingual-e5-small，int8）：把化验单上印的名称（中文或英文）和指标目录的名字都变成 384 维向量，按相似度找候选。
   只用来给用户排候选，不自动入库；模型出错或没下载，整个匹配这一步跳过，识别和手动选择照常。
   e5 要求查询和被查文本分别加 "query: " / "passage: " 前缀。onnxruntime 由调用方给（worker 里才加载），分词器是 @huggingface/tokenizers。 */
import { Tokenizer } from "@huggingface/tokenizers";
import type { OrtLike } from "./engine.ts";

export const EMBED_DIM = 384;
const MAX_TOKENS = 64;
const BATCH = 16;

export interface Embedder {
  /** 每段文字一个单位长度的向量 */
  embed(texts: readonly string[], kind: "query" | "passage"): Promise<Float32Array[]>;
  close(): Promise<void>;
}

export interface EmbedModel {
  model: Uint8Array;
  tokenizer: Record<string, unknown>;
  tokenizerConfig: Record<string, unknown>;
}

export async function createEmbedder(ort: OrtLike, m: EmbedModel): Promise<Embedder> {
  const session = await ort.InferenceSession.create(m.model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
  const tok = new Tokenizer(m.tokenizer, m.tokenizerConfig);
  const names = new Set(session.inputNames);
  return {
    async embed(texts, kind) {
      const out: Float32Array[] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const enc = texts.slice(i, i + BATCH).map((t) => tok.encode(`${kind}: ${t}`));
        const ids = enc.map((e) => e.ids.slice(0, MAX_TOKENS));
        const len = Math.max(...ids.map((x) => x.length));
        const n = ids.length;
        const idData = new BigInt64Array(n * len);
        const maskData = new BigInt64Array(n * len);
        for (const [r, row] of ids.entries()) {
          for (const [c, id] of row.entries()) {
            idData[r * len + c] = BigInt(id);
            maskData[r * len + c] = 1n;
          }
        }
        const feeds: Record<string, unknown> = {
          input_ids: new ort.Tensor("int64", idData, [n, len]),
          attention_mask: new ort.Tensor("int64", maskData, [n, len]),
        };
        if (names.has("token_type_ids")) feeds.token_type_ids = new ort.Tensor("int64", new BigInt64Array(n * len), [n, len]);
        const res = await session.run(feeds);
        const h = res[session.outputNames[0] as string];
        if (!h) throw new Error("embed output");
        const data = h.data as Float32Array;
        for (let r = 0; r < n; r++) {
          /* 平均池化（只算有字的位置），再归一化 */
          const v = new Float32Array(EMBED_DIM);
          const count = (ids[r] as number[]).length;
          for (let c = 0; c < count; c++)
            for (let d = 0; d < EMBED_DIM; d++) v[d] = (v[d] as number) + (data[(r * len + c) * EMBED_DIM + d] as number);
          let norm = 0;
          for (let d = 0; d < EMBED_DIM; d++) norm += (v[d] as number) ** 2;
          norm = Math.sqrt(norm) || 1;
          for (let d = 0; d < EMBED_DIM; d++) v[d] = (v[d] as number) / norm;
          out.push(v);
        }
      }
      return out;
    },
    async close() {
      await session.release?.();
    },
  };
}

export const cosine = (a: Float32Array, b: Float32Array): number => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] as number) * (b[i] as number);
  return s;
};
