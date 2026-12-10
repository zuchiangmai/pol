import { expect, it } from "vitest";
import { AiError, createAiClient } from "../src/client/ai/ai-client.ts";

it("stopping ends the call at once, even while the worker is still busy, and the worker is told to cancel", async () => {
  const sent: unknown[] = [];
  let emit: (data: unknown) => void = () => undefined;
  const client = createAiClient(() => ({
    postMessage: (m) => sent.push(m),
    terminate: () => undefined,
    listen(onData) {
      emit = onData;
    },
  }));
  const ctl = new AbortController();
  const deltas: string[] = [];
  const done = client.complete("k", { messages: [] }, { signal: ctl.signal, onDelta: (d) => deltas.push(d.text) });
  ctl.abort();
  const err = await done.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(AiError);
  expect(err instanceof AiError && err.code).toBe("cancelled");
  expect(sent.at(-1)).toMatchObject({ op: "cancel", target: 1 });
  emit({ id: 1, evt: "delta", delta: { kind: "text", text: "late" } });
  expect(deltas).toEqual([]);
});
