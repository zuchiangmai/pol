import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { EntryId, EntryQuery } from "@earendil-works/pi-durable";
import type { PiEntriesPage, PiServerMessage } from "pi-session-view";
import type { DemosHarness } from "./harness.ts";

const MAX_PAGE = 100;
const BUFFERED_FRAMES = 16;
const KEEPALIVE_MS = 15_000;

function entryId(value: unknown, name: string): EntryId | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(`Invalid ${name}.`);
  return value as EntryId;
}

export async function openLiveView(harness: DemosHarness, threadId: string, from?: unknown): Promise<ReadableStream<Uint8Array>> {
  const start = entryId(from, "from");
  const conversation = await harness.threadConversation(threadId);
  const watch = await conversation.watch(BACKGROUND_CONTEXT, start === undefined ? undefined : { from: start });
  const encoder = new TextEncoder();
  const frame = (message: PiServerMessage) => encoder.encode(`data: ${JSON.stringify(message)}\n\n`);
  let keepalive: ReturnType<typeof setInterval> | undefined;
  let resume: (() => void) | undefined;
  let open = true;
  const wake = () => {
    resume?.();
    resume = undefined;
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        controller.enqueue(frame({ type: "view", session: threadId, view: watch.value }));
        watch.start(async (call) => {
          if (call.kind !== "value" || !open) return;
          controller.enqueue(frame({ type: "ops", session: threadId, ops: call.ops }));
          if ((controller.desiredSize ?? 1) > 0) return;
          await new Promise<void>((resolve) => {
            resume = resolve;
          });
        });
        keepalive = setInterval(() => {
          if ((controller.desiredSize ?? 0) > 0) controller.enqueue(encoder.encode(": keepalive\n\n"));
        }, KEEPALIVE_MS);
        keepalive.unref?.();
        void watch.closed.then(() => {
          clearInterval(keepalive);
          if (open) controller.close();
          open = false;
        });
      },
      pull: wake,
      async cancel() {
        open = false;
        clearInterval(keepalive);
        wake();
        await watch.stop();
      },
    },
    { highWaterMark: BUFFERED_FRAMES },
  );
}

export async function readLiveEntries(harness: DemosHarness, threadId: string, query: unknown, limit: unknown): Promise<PiEntriesPage> {
  const { minEntryId, maxEntryId, order } = (query ?? {}) as Record<string, unknown>;
  if (order !== undefined && order !== "ascending" && order !== "descending") throw new Error("Invalid order.");
  if (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid limit.");
  const min = entryId(minEntryId, "minEntryId");
  const max = entryId(maxEntryId, "maxEntryId");
  const checked: Omit<EntryQuery, "conversationId"> = {
    ...(min === undefined ? {} : { minEntryId: min }),
    ...(max === undefined ? {} : { maxEntryId: max }),
    ...(order === undefined ? {} : { order }),
  };
  const conversation = await harness.threadConversation(threadId);
  return await conversation.entries(checked, Math.min(limit, MAX_PAGE), undefined, BACKGROUND_CONTEXT);
}
