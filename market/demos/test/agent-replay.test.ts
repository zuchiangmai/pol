import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as app from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

const city = "did:zu:city";
const me = "did:zu:coordinator";
const now = 100_000;

function device(store: Map<string, Map<string, ValueMap>>, starts: string[], disconnect = false) {
  const withDisk: typeof app = {
    ...app,
    apply(ctx) {
      const data: typeof ctx.data = {
        async read(type) {
          return [...(store.get(type) ?? [])].map(([key, value]) => ({ key, value }));
        },
        async write(type, key, value) {
          const rows = store.get(type) ?? new Map<string, ValueMap>();
          rows.set(key, value);
          store.set(type, rows);
        },
        async remove(type, key) {
          store.get(type)?.delete(key);
        },
      };
      app.apply(
        new Proxy(ctx, {
          get(target, key, receiver) {
            if (key === "data") return data;
            const val: unknown = Reflect.get(target, key, receiver);
            return typeof val === "function" ? val.bind(target) : val;
          },
        }),
      );
    },
  };
  const dev = start(withDisk, { city, me, now, roles: ["coordinator"] });
  dev.seed(city, { type: "city/role", key: "coord", to: city, at: now - 1, body: { who: me, kind: "coordinator", ok: true } });
  dev.serve("agent", async (call, input) => {
    if (call === "start") {
      starts.push(String(input.id));
      if (disconnect) throw new Error("Connection lost after acceptance");
      return { job: "job", bot: "content", role: "editor", owner: city, state: "done" };
    }
    if (call === "get") return { job: "job", owner: city, bot: "content", role: "editor", state: "done", events: [], tokens: 1, steps: 1 };
    if (call === "list") return { jobs: [] };
    return {};
  });
  return dev;
}

test("retry after losing a start response reuses its ID across reload, then a new equal prompt gets a fresh ID", async () => {
  const rows = new Map<string, Map<string, ValueMap>>();
  const starts: string[] = [];
  const request = { ask: "Prepare a recap", bot: "content" };
  const first = device(rows, starts, true);
  await first.settle();
  expect((await first.model<DemosModel>("demos").commands.dispatch.run(request)).ok).toBe(false);
  first.dispose();
  const resumed = device(rows, starts);
  try {
    await resumed.settle();
    const dispatch = resumed.model<DemosModel>("demos").commands.dispatch;
    expect(starts).toHaveLength(1);
    expect((await dispatch.run(request)).ok).toBe(true);
    expect((await dispatch.run(request)).ok).toBe(true);
    expect(starts).toHaveLength(3);
    expect(starts[0]).toBe(starts[1]);
    expect(starts[1]).not.toBe(starts[2]);
  } finally {
    resumed.dispose();
  }
});

test("a local success receipt cannot mask a different request with the same explicit ID", async () => {
  const starts: string[] = [];
  const client = device(new Map(), starts);
  try {
    await client.settle();
    const dispatch = client.model<DemosModel>("demos").commands.dispatch;
    const args = { ask: "A", bot: "content", idempotencyKey: "1" };
    expect((await dispatch.run(args)).ok).toBe(true);
    expect((await dispatch.run(args)).ok).toBe(true);
    expect(await dispatch.run({ ...args, ask: "B" })).toMatchObject({ ok: false, error: { retryable: false } });
    expect(starts).toEqual(["1"]);
  } finally {
    client.dispose();
  }
});
