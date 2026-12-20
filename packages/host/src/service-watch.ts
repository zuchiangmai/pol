import { diffRevisions, type JsonValue } from "@earendil-works/chord/delta";
import { SvcFailure } from "@pol/svc-kit";
import { type FieldDescription, toJson, type ValueMap, valueProblem } from "@pol/zu";
import { CORS } from "./respond.ts";

const encoder = new TextEncoder();
const heartbeat = encoder.encode(":\n\n");

export function serviceWatch(
  request: Request,
  output: FieldDescription,
  open: (signal: AbortSignal) => AsyncIterable<ValueMap>,
  allowed: () => Promise<boolean>,
): Response {
  const closed = new AbortController();
  const iterator = open(closed.signal)[Symbol.asyncIterator]();
  let previous: JsonValue | undefined;
  let beat: ReturnType<typeof setInterval>;
  const stop = () => {
    if (closed.signal.aborted) return;
    closed.abort();
    clearInterval(beat);
    request.signal.removeEventListener("abort", stop);
    void iterator.return?.().catch(() => undefined);
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(heartbeat);
      beat = setInterval(() => {
        if (controller.desiredSize && controller.desiredSize > 0) controller.enqueue(heartbeat);
      }, 15_000);
      request.signal.addEventListener("abort", stop, { once: true });
      if (request.signal.aborted) stop();
    },
    async pull(controller) {
      try {
        if (closed.signal.aborted) return controller.close();
        const frame = await iterator.next();
        if (closed.signal.aborted) return controller.close();
        if (frame.done) {
          controller.enqueue(encoder.encode("event: end\n\n"));
          controller.close();
          stop();
          return;
        }
        if (!(await allowed())) throw new SvcFailure("deny");
        if (closed.signal.aborted) return controller.close();
        if (valueProblem(output, frame.value, "output")) throw new SvcFailure("broken");
        const current = toJson(frame.value);
        const ops = previous === undefined ? [["r", current]] : diffRevisions(previous, current);
        previous = current;
        controller.enqueue(ops.length ? encoder.encode(`data: ${JSON.stringify(ops)}\n\n`) : heartbeat);
      } catch (err) {
        if (closed.signal.aborted) return;
        const word = err instanceof SvcFailure ? err.word : "broken";
        controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify(word)}\n\n`));
        controller.close();
        stop();
      }
    },
    cancel: stop,
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream",
      "cache-control": "private, no-store, no-transform",
      "x-accel-buffering": "no",
      ...CORS,
    },
  });
}
