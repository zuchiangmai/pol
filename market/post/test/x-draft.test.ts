import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { attachZuPostBridge } from "../src/client/zupost-bridge.ts";
import * as post from "../src/index.ts";
import type { PostModel } from "../src/model.ts";

const me = "did:zu:ada";
const city = "did:zu:city";
const primary = { id: "101", handle: "ada", name: "Ada", owner: "me", broken: false } as const;
const input = {
  cityHost: "example.com",
  viewerDid: me,
  cityDid: city,
  sourceId: "story",
  expectedHandle: "@ada",
  target: { platform: "x", owner: "me", account: "101" },
  article: {
    title: "Story",
    cover: { cid: "render-1", mime: "image/jpeg", bytes: new Uint8Array([255, 216, 255, 217]) },
    blocks: [
      { kind: "heading", text: "Original heading" },
      { kind: "image", media: { cid: "photo", mime: "image/jpeg" }, caption: "One" },
      { kind: "image", media: { cid: "photo", mime: "image/jpeg" }, caption: "Two" },
      { kind: "paragraph", text: "Closing" },
    ],
  },
} as const;

async function harness() {
  const saved: ValueMap[] = [];
  const published: string[] = [];
  let empty = false;
  let switchAccount = false;
  const device = start(post, {
    city,
    me,
    residents: [me],
    now: 10_000,
    services: {
      x: async (name, data): Promise<ValueMap> => {
        if (name === "state")
          return {
            on: true,
            authKind: "oauth",
            queued: 0,
            broken: false,
            accounts: [
              primary,
              { ...primary, id: "102", handle: "alice" },
              { ...primary, id: "103", handle: "team", broken: true },
              { ...primary, id: "104", handle: "city", owner: "city" },
              { ...primary, id: "105", handle: "org", owner: "delegated", holder: "did:zu:org" },
            ],
          };
        if (name === "upload") {
          if (switchAccount) device.as("did:zu:someone");
          return { cid: data.cid ?? "uploaded" };
        }
        if (name === "publish" || name === "schedule") published.push(name);
        if (name === "savedraft") {
          saved.push(data);
          if (!empty) return { items: [{ id: "998", url: "https://x.com/compose/articles" }] };
        }
        return { items: [] };
      },
    },
  });
  const commands = device.model<PostModel>("post").commands;
  await commands.refreshConnections.run({});
  return {
    device,
    commands,
    saved,
    published,
    switchDuringUpload: () => {
      switchAccount = true;
    },
    omitResponse: () => {
      empty = true;
    },
  };
}

test("a disabled X target never falls back to another account or a local receipt", async () => {
  const { device, commands, saved, published } = await harness();
  const created = await commands.create.run({ text: "Local story" });
  if (!created.ok) throw new Error(created.error.messageKey);
  const result = await commands.pushXDraft.run({ id: created.data.id, target: { platform: "x", owner: "me", account: "103" } });
  expect(published).toEqual([]);
  expect(saved).toEqual([]);
  expect(result.ok).toBe(false);
  device.dispose();
});

test("X drafts preserve duplicate media positions, explicit cover and distinct account keys without publishing", async () => {
  const { device, commands, saved, published, omitResponse } = await harness();
  const response = await commands.saveXDraft.run(input);
  expect(response).toMatchObject({ ok: true, data: { id: "998", handle: "ada", account: "101" } });
  expect(saved[0]).toMatchObject({ account: "101", article: { draftOnly: true, title: "Story", blocks: input.article.blocks } });
  expect(saved[0]?.article).not.toHaveProperty("cover.bytes");
  expect(saved[0]?.article).not.toHaveProperty("cover.cid", "render-1");
  expect(saved[0]).not.toHaveProperty("posts");
  await commands.saveXDraft.run(input);
  expect(saved[0]?.id).toBe(saved[1]?.id);
  await commands.saveXDraft.run({ ...input, expectedHandle: "alice", target: { ...input.target, account: "102" } });
  expect(saved[2]).toMatchObject({ account: "102" });
  expect(saved[0]?.id).not.toBe(saved[2]?.id);
  omitResponse();
  expect((await commands.saveXDraft.run(input)).ok).toBe(false);
  expect(published).toEqual([]);
  expect(device.records("post/note")).toHaveLength(0);
  device.dispose();
});

test("X drafts reject mismatched city, viewer, handle, account and incomplete blocks before sending", async () => {
  const { device, commands, saved, published } = await harness();
  for (const invalid of [
    { cityDid: "did:zu:other" },
    { viewerDid: "did:zu:bob" },
    { expectedHandle: "bob" },
    { target: { ...input.target, account: "102" } },
    { target: { ...input.target, owner: "delegated" as const } },
    { article: { title: "Invalid", blocks: [{ kind: "image" as const }] } },
  ]) {
    expect((await commands.saveXDraft.run({ ...input, ...invalid })).ok).toBe(false);
  }
  expect(saved).toEqual([]);
  expect(published).toEqual([]);
  device.dispose();
});

test("a changed viewer during media staging stops the draft before creation", async () => {
  const { device, commands, saved, published, switchDuringUpload } = await harness();
  switchDuringUpload();
  expect((await commands.saveXDraft.run(input)).ok).toBe(false);
  expect(saved).toHaveLength(0);
  expect(published).toHaveLength(0);
  device.dispose();
});

test("the ZuPost bridge validates source, origin and identities before sending ordered images through Post", async () => {
  const { device, commands, saved, published } = await harness();
  const postMessage = vi.fn();
  const origin = "https://example.com";
  const target = Object.assign(new EventTarget(), { location: { origin, host: "example.com" }, postMessage });
  vi.stubGlobal("window", target);
  const detach = attachZuPostBridge(
    () => device.model<PostModel>("post").sources.studio.getSnapshot(),
    () => () => {},
    {
      upsertReceipt: async () => {
        throw Error("unexpected receipt");
      },
      readFile: async () => undefined,
      loadTapeQuotes: async () => [],
      saveXDraft: async (payload) => {
        const response = await commands.saveXDraft.run(payload);
        if (!response.ok) throw Error(response.error.messageKey);
        return response.data;
      },
    },
  );
  const raw = { ...input, article: { ...input.article, cover: { cid: "render-1", mime: "image/jpeg", bytesBase64: "/9j/2Q==" } } };
  const send = (payload: unknown, from = origin, source: EventTarget = target) =>
    target.dispatchEvent(
      Object.assign(new Event("message"), {
        origin: from,
        source,
        data: { channel: "zupost-city-bridge", direction: "from-extension", type: "ZUPOST_SAVE_X_DRAFT", reqId: "job", payload },
      }),
    );
  try {
    expect(postMessage.mock.calls[0]?.[0]).toMatchObject({ payload: { session: { xDraftApi: true } } });
    send(raw, "https://other.example.com");
    send(raw, origin, new EventTarget());
    expect(postMessage).toHaveBeenCalledTimes(1);
    for (const mismatch of [
      { cityHost: "other.example.com" },
      { viewerDid: "did:zu:other" },
      { expectedHandle: "bob" },
      { cityDid: null },
      { sourceId: "" },
    ]) {
      send({ ...raw, ...mismatch });
      await Promise.resolve();
      expect(postMessage.mock.lastCall?.[0]).toMatchObject({ reqId: "job", ok: false });
    }
    expect(saved).toEqual([]);
    send(raw);
    await device.settle();
    expect(postMessage.mock.lastCall?.[0]).toMatchObject({
      type: "ZUPOST_RPC_RESULT",
      reqId: "job",
      ok: true,
      data: { account: "101", id: "998", url: "https://x.com/compose/articles/edit/998" },
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]?.article).toMatchObject({ blocks: input.article.blocks });
    expect(saved[0]?.article).not.toHaveProperty("cover.bytesBase64");
    expect(published).toEqual([]);
  } finally {
    detach();
    vi.unstubAllGlobals();
    device.dispose();
  }
});

test("personal, city and delegated accounts save independently, and cannot borrow another holder’s authorization", async () => {
  const { device, commands, saved, published } = await harness();
  try {
    const delegated = { platform: "x", owner: "delegated", holder: "did:zu:org", account: "105" } as const;
    const results = await Promise.all([
      commands.saveXDraft.run(input),
      commands.saveXDraft.run({ ...input, target: { platform: "x", owner: "city", account: "104" }, expectedHandle: "city" }),
      commands.saveXDraft.run({ ...input, target: delegated, expectedHandle: "@org" }),
      commands.saveXDraft.run({ ...input, target: { ...delegated, holder: "did:zu:other" }, expectedHandle: "org" }),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, true, true, false]);
    expect(saved).toHaveLength(3);
    expect(new Set(saved.map((r) => r.id)).size).toBe(3);
    expect(saved.find((r) => r.account === "105")).toMatchObject({ owner: "delegated", holder: delegated.holder });
    expect(saved.find((r) => r.account === "104")).toMatchObject({ owner: "city" });
    expect(published).toEqual([]);
  } finally {
    device.dispose();
  }
});
