import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as app from "../src/index.ts";
import type { CardModel } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const CHARLIE = "did:zu:charlie";

test("card model is ready offline while host hangs, derives roles and contacts, and writes pending site/card locally", async () => {
  const device = start(app, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    residents: [ADA, BOB],
    offline: true,
    hangHost: true,
  });
  device.seed(CITY, {
    type: "city/role",
    key: "role-coord",
    to: CITY,
    body: { who: ADA, kind: "coordinator", ok: true },
  });
  device.seed(CITY, {
    type: "city/role",
    key: "role-res",
    to: CITY,
    body: { who: BOB, kind: "resident", ok: true },
  });
  device.seed(ADA, { type: "garden/name", key: "ada", to: CITY, body: {} });
  device.seed(BOB, {
    type: "site/card",
    key: "card",
    to: CITY,
    body: {
      name: "鲍勃",
      bio: "研究分布式协作",
      links: [{ kind: "wechat", label: "微信", url: "", value: "bob_wx" }],
      direction: "vertical",
    },
  });
  device.seed(CHARLIE, {
    type: "site/card",
    key: "card",
    to: "did:zu:other-city",
    body: { name: "错误城邦", bio: "", links: [] },
  });

  await device.settle();
  const handed = device.allShown().find((s) => s.view === "card");
  expect(handed).toBeDefined();
  const model = handed?.api as CardModel;

  const initial = model.sources.cards.getSnapshot();
  expect(initial.me).toBe(ADA);
  expect(initial.city).toBe(CITY);
  expect(initial.people[ADA]).toMatchObject({
    name: "ada",
    handle: "ada",
    role: "coordinator",
    hasGarden: false,
  });
  expect(initial.people[BOB]).toMatchObject({
    name: "鲍勃",
    bio: "研究分布式协作",
    role: "resident",
    contacts: [{ mode: "copy", kind: "wechat", label: "微信", value: "bob_wx" }],
  });
  expect(initial.people[CHARLIE]).toBeUndefined();

  await unwrapOutcome(
    model.commands.set.run({
      name: "阿达",
      bio: "周四夜话主理人",
      contacts: [
        { kind: "telegram", value: "@ada_chiangmai" },
        { kind: "wechat", value: "ada_wx_2026" },
        { kind: "email", value: "ada@zuzalu.org" },
      ],
      avatarBytes: new Uint8Array([137, 80, 78, 71]),
      avatarMime: "image/png",
    }),
  );

  const updated = model.sources.cards.getSnapshot();
  expect(updated.people[ADA]).toMatchObject({
    name: "阿达",
    handle: "ada",
    bio: "周四夜话主理人",
    pending: true,
    contacts: [
      { mode: "open", kind: "telegram", display: "@ada_chiangmai", href: "https://t.me/ada_chiangmai" },
      { mode: "copy", kind: "wechat", value: "ada_wx_2026" },
      { mode: "email", kind: "email", email: "ada@zuzalu.org", href: "mailto:ada@zuzalu.org" },
    ],
  });
  expect(updated.people[ADA]?.avatar && "file" in updated.people[ADA].avatar).toBe(true);
  expect(device.records("site/card").some((r) => r.pending === true)).toBe(true);

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (!listed.ok) throw new Error("expected card.list ok");
  expect(listed.data.cards.map((c) => c.did).sort()).toEqual([ADA, BOB]);

  const got = await model.commands.get.run({ person: "@ada" });
  expect(got.ok).toBe(true);
  if (!got.ok) throw new Error("expected card.get ok");
  expect(got.data).toMatchObject({ did: ADA, name: "阿达", hasAvatar: true });

  const updatedViaCmd = await model.commands.set.run({ bio: "CLI updated bio", clearAvatar: true });
  expect(updatedViaCmd.ok).toBe(true);
  if (!updatedViaCmd.ok) throw new Error("expected card.set ok");
  expect(updatedViaCmd.data).toMatchObject({ did: ADA, bio: "CLI updated bio", hasAvatar: false });

  const removed = await model.commands.remove.run({});
  expect(removed.ok).toBe(true);
  if (!removed.ok) throw new Error("expected card.remove ok");
  expect(removed.data).toEqual({ removed: true, did: ADA });

  const missing = await model.commands.get.run({ person: "@unknown" });
  expect(missing.ok).toBe(false);
  if (missing.ok) throw new Error("expected card.get not_found");
  expect(missing.error.code).toBe("not_found");
  expect(missing.error.nextStep).toBeTruthy();

  device.dispose();
  expect(device.activeUnits()).toBe(0);
});

test("cold-start saveCard resolves seeded garden handle before writing fallback name", async () => {
  const device = start(app, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    residents: [ADA],
    offline: true,
    hangHost: true,
  });
  device.seed(ADA, { type: "garden/name", key: "ada", to: CITY, body: {} });
  const handed = device.allShown().find((s) => s.view === "card");
  expect(handed).toBeDefined();
  const model = handed?.api as CardModel;

  await unwrapOutcome(model.commands.set.run({ name: "", bio: "Cold bio", contacts: [] }));
  expect(device.records("site/card").find((r) => r.header.key === "card")?.body).toMatchObject({
    name: "ada",
    bio: "Cold bio",
  });
  device.dispose();
});

test("card.list and card.get paginate with limit and cursor", async () => {
  const device = start(app, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    residents: [ADA, BOB, CHARLIE],
    offline: true,
    hangHost: true,
  });
  device.seed(ADA, {
    type: "site/card",
    key: "card",
    to: CITY,
    body: {
      name: "Ada",
      bio: "Bio A",
      links: [
        { kind: "telegram", label: "TG", url: "", value: "@ada" },
        { kind: "github", label: "GH", url: "", value: "ada" },
        { kind: "email", label: "Email", url: "", value: "ada@zuzalu.org" },
      ],
    },
  });
  device.seed(BOB, { type: "site/card", key: "card", to: CITY, body: { name: "Bob", bio: "Bio B", links: [] } });
  device.seed(CHARLIE, { type: "site/card", key: "card", to: CITY, body: { name: "Charlie", bio: "Bio C", links: [] } });
  const handed = device.allShown().find((s) => s.view === "card");
  const model = handed?.api as CardModel;

  for (const spec of Object.values(model.commands)) {
    expect(spec.ret).toBeDefined();
  }

  const list1 = await model.commands.list.run({ limit: 2 });
  expect(list1.ok).toBe(true);
  if (!list1.ok) return;
  expect(list1.data.cards).toHaveLength(2);
  expect(list1.data.nextCursor).toBeTruthy();

  const list2 = await model.commands.list.run({ limit: 2, cursor: list1.data.nextCursor ?? "" });
  expect(list2.ok).toBe(true);
  if (!list2.ok) return;
  expect(list2.data.cards).toHaveLength(1);
  expect(list2.data.nextCursor).toBeUndefined();

  const get1 = await model.commands.get.run({ limit: 2 });
  expect(get1.ok).toBe(true);
  if (!get1.ok) return;
  expect(get1.data.contacts).toHaveLength(2);
  expect(get1.data.nextCursor).toBe("2");

  const get2 = await model.commands.get.run({ limit: 2, cursor: get1.data.nextCursor ?? "" });
  expect(get2.ok).toBe(true);
  if (!get2.ok) return;
  expect(get2.data.contacts).toHaveLength(1);
  expect(get2.data.nextCursor).toBeUndefined();

  device.dispose();
});
