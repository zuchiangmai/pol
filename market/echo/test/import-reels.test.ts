import { unwrapOutcome } from "@pol/app-kit";
import { expect, onTestFinished, test } from "vitest";
import type { EchoModel } from "../src/model.ts";
import { startEchoHost } from "./host-harness.ts";

const city = "did:web:city.example";
const me = "did:web:desk.example";
const owner = "did:web:publisher.example";
const now = 1_700_000_000_000;
const target = "w-archive";
const key = "ins:AbCd_123";
const row = { key, plays: 0, at: now - 5000 };

async function fixture(manager = true) {
  const dev = startEchoHost({ me, city, roles: manager ? ["coordinator"] : [], residents: [me, owner], now });
  onTestFinished(() => dev.dispose());
  if (manager) dev.office("coordinator", [me]);
  else dev.office("coordinator", [owner]);
  const model = dev.model<EchoModel>("echo");
  dev.seed(manager ? me : owner, {
    type: "echo/watch",
    key: target,
    to: city,
    at: now - 800000,
    body: {
      kind: "creator",
      title: "Gallery",
      handles: [{ pf: "ins", handle: "gallery" }],
      terms: ["Gallery"],
      domains: [],
      sources: ["ins"],
    },
  });
  for (const [code, author, path] of [
    ["AbCd_123", "studio", "reel"],
    ["Photo123", "gallery", "p"],
    ["Other123", "elsewhere", "reel"],
    ["Owned123", "gallery", "reel"],
  ] as const) {
    dev.seed(city, {
      type: "echo/mention",
      key: `ins:${code}`,
      to: city,
      at: now - 100000,
      body: {
        of: target,
        targets: [target, "other"],
        role: "own",
        via: "search",
        pf: "ins",
        ai: "y",
        kind: "post",
        author,
        at: now - 900000,
        url: `https://www.instagram.com/${path}/${code}/`,
        ...(author === "studio" ? { q: "ins:@gallery" } : {}),
        snaps: [
          {
            at: now - 100000,
            n: [
              ["like", 26],
              ["reply", 3],
            ],
          },
        ],
      },
    });
  }
  await dev.syncHost();
  const write = (items: (typeof row)[]) => model.commands.importReelPlays.run({ target, items });
  const stored = (k = key) => dev.host.stateStore.getMention(target, k);
  return { dev, model, write, stored };
}

test("verified collaborators and account owners can receive measured plays without replacing city observations", async () => {
  const { dev, model, write, stored } = await fixture();
  const items = [row, { ...row, key: "ins:Owned123", plays: 17 }];
  expect(await unwrapOutcome(write(items))).toMatchObject({ updated: 2 });
  await dev.syncHost();
  expect(model.sources.echo.getSnapshot().contents?.find((r) => r.key === key)).toMatchObject({
    views: 0,
    likes: 26,
    platformReplies: 3,
    originalAuthor: "studio",
  });
  expect(stored(key)).toMatchObject({ via: "search", target, author: "studio", q: "ins:@gallery" });
  expect(stored(key)?.snaps?.some((s) => s.at === row.at && s.views === 0)).toBe(true);
  expect(dev.records("echo/mention").filter((r) => r.header.by === me)).toHaveLength(0);
  expect(await unwrapOutcome(write(items))).toMatchObject({ updated: 0 });
  expect((await write([{ ...row, plays: 1 }])).ok).toBe(false);
  expect(await unwrapOutcome(write([{ ...row, plays: 9, at: now }]))).toMatchObject({ updated: 1 });
  expect(model.sources.echo.getSnapshot().contents?.find((r) => r.key === key)).toMatchObject({ views: 9, likes: 26, platformReplies: 3 });
});

test("validate the entire batch before writing any mention", async () => {
  const { write, stored } = await fixture();
  const before = stored("ins:Owned123")?.snaps?.length ?? 0;
  for (const bad of [
    { key: "ins:Unknown" },
    { key: "ins:Photo123" },
    { key: "ins:Other123" },
    { plays: -1 },
    { at: now + 3600000 },
    { at: now - 1000000 },
  ]) {
    const result = await write([
      { ...row, key: "ins:Owned123" },
      { ...row, ...bad },
    ]);
    expect(result).toMatchObject({ ok: false, error: { code: "invalid" } });
  }
  expect(stored("ins:Owned123")?.snaps?.length ?? 0).toBe(before);
});

test("a resident cannot add plays to another creator's watch", async () => {
  const { write, stored } = await fixture(false);
  const before = stored()?.snaps?.length ?? 0;
  expect(await write([row])).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(stored()?.snaps?.length ?? 0).toBe(before);
});

test("a newer city observation keeps the measured play count until it publishes another value", async () => {
  const { dev, write, model } = await fixture();
  await unwrapOutcome(write([{ ...row, plays: 19 }]));
  dev.tick(120000);
  dev.host.stateStore.upsertMention({
    target,
    key,
    pf: "ins",
    url: "https://www.instagram.com/reel/AbCd_123/",
    author: "studio",
    q: "ins:@gallery",
    role: "own",
    via: "search",
    by: city,
    updatedAt: now + 120000,
    ai: "y",
    kind: "post",
    at: now - 900000,
    snaps: [
      {
        at: now + 120000,
        n: [
          ["like", 30],
          ["reply", 0],
        ],
      },
    ],
  });
  await dev.syncHost();
  expect(model.sources.echo.getSnapshot().contents?.find((r) => r.key === key)).toMatchObject({ views: 19, likes: 30, platformReplies: 0 });
});

test("updating plays on one watch does not overwrite an existing mention belonging to another watch", async () => {
  const { dev, write } = await fixture();
  dev.host.stateStore.upsertMention({
    target: "elsewhere",
    key,
    pf: "ins",
    url: "https://www.instagram.com/reel/AbCd_123/",
    via: "hand",
    by: me,
    updatedAt: now - 50000,
    snaps: [{ at: now - 50000, views: 555 }],
  });
  await unwrapOutcome(write([row]));
  expect(dev.host.stateStore.getMention("elsewhere", key)?.snaps?.at(-1)?.views).toBe(555);
});

test("an earlier play observation may fill a gap but cannot replace a known value or its timestamp", async () => {
  const { dev, model, write, stored } = await fixture();
  const old = { ...row, at: now - 110000, plays: 17 };
  expect(await unwrapOutcome(write([old]))).toMatchObject({ updated: 1 });
  await dev.syncHost();
  expect(model.sources.echo.getSnapshot().contents?.find((p) => p.key === old.key)).toMatchObject({
    views: 17,
    likes: 26,
    platformReplies: 3,
  });
  expect(stored()?.snaps?.some((s) => s.at === old.at && s.views === 17)).toBe(true);
  expect(await unwrapOutcome(write([old]))).toMatchObject({ updated: 0 });
  expect(await write([{ ...old, at: old.at - 10000, plays: 22 }])).toMatchObject({ ok: false });
});
