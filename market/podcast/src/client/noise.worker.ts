import { DeepFilter } from "@lofcz/deepfilternet-web";

export interface NoiseRequest {
  readonly wasmBytes: Uint8Array;
  readonly samples: Float32Array;
  readonly attenuationDb: number;
}

export type NoiseReply =
  | { readonly kind: "progress"; readonly share: number }
  | { readonly kind: "done"; readonly samples: Float32Array }
  | { readonly kind: "failed"; readonly message: string };

const reply = (m: NoiseReply, transfer: Transferable[] = []): void => postMessage(m, { transfer });

addEventListener("message", (event: MessageEvent<NoiseRequest>) => {
  const { wasmBytes, samples, attenuationDb } = event.data;
  void (async () => {
    const wasmUrl = URL.createObjectURL(new Blob([wasmBytes as BlobPart], { type: "application/wasm" }));
    try {
      const df = await DeepFilter.create({ wasmUrl, attenuationLimit: attenuationDb });
      const n = df.frameLength;
      const out = new Float32Array(samples.length);
      const frame = new Float32Array(n);
      const every = Math.max(1, Math.floor(samples.length / n / 100));
      for (let at = 0, k = 0; at < samples.length; at += n, k++) {
        frame.fill(0);
        frame.set(samples.subarray(at, Math.min(samples.length, at + n)));
        const clean = df.process(frame);
        out.set(clean.subarray(0, Math.min(n, samples.length - at)), at);
        if (k % every === 0) reply({ kind: "progress", share: at / samples.length });
      }
      df.destroy();
      reply({ kind: "done", samples: out }, [out.buffer]);
    } catch (err) {
      reply({ kind: "failed", message: err instanceof Error ? err.message : String(err) });
    } finally {
      URL.revokeObjectURL(wasmUrl);
    }
  })();
});
