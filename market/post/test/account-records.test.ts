// The person's own connected accounts as their sealed rows (pol#122), through the model's real actions: a row that
// arrives (from another device of theirs) shows with no host answering, a sign-in writes one, disconnecting works
// offline and tells the host once it is back, and an account the host lost shows as needing to be connected again.

import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { AccountTable, accountKey } from "../src/accounts.ts";
import * as postApp from "../src/index.ts";
import type { PostModel } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 27, 4, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";

interface Held {
  readonly id: string;
  readonly handle: string;
}

function fakeX(held: readonly Held[]) {
  const host = {
    accounts: [...held],
    down: false,
    calls: [] as string[],
    service: async (call: string, input: ValueMap): Promise<ValueMap> => {
      host.calls.push(call);
      if (host.down) throw Object.assign(new Error("cannot reach the city host"), { word: "offline" });
      if (call === "state") {
        const first = host.accounts[0];
        return {
          on: first !== undefined,
          broken: false,
          authKind: "oauth",
          queued: 0,
          ...(first ? { account: { id: first.id, handle: first.handle, name: "Ada" } } : {}),
          accounts: host.accounts.map((a) => ({ id: a.id, handle: a.handle, name: "Ada", owner: "me", broken: false })),
        };
      }
      if (call === "login") {
        const a = { id: String(input.handle), handle: String(input.handle) };
        host.accounts.push(a);
        return { account: { id: a.id, handle: a.handle, name: "Ada" } };
      }
      if (call === "logout") {
        host.accounts = host.accounts.filter((a) => a.id !== input.account);
        return {};
      }
      if (call === "queue") return { jobs: [] };
      return {};
    },
  };
  return host;
}

function open(x: ReturnType<typeof fakeX>) {
  const device = start(postApp, { me: ADA, city: CITY, now: NOW, services: { x: x.service } });
  const model = device.model<PostModel>("post");
  const xOf = () => model.sources.studio.getSnapshot().platforms.find((p) => p.platform === "x");
  return { device, model, xOf };
}

const row = (id: string, handle: string) => ({ city: CITY, platform: "x", id, handle, name: "Ada", at: NOW });

test("a row that arrives shows its account and goes on new drafts, with no host answering", async () => {
  const x = fakeX([]);
  x.down = true;
  const { device, model, xOf } = open(x);
  device.online(false);
  await device.settle();
  expect(xOf()?.accounts).toEqual([]);

  // As a row written on the person's other device arrives here.
  await AccountTable.put(device.ctx.pod, { key: accountKey(CITY, "x", "x-ada"), body: row("x-ada", "ada_x") });
  await device.settle();
  expect(xOf()?.accounts.map((a) => [a.handle, a.owner, a.broken])).toEqual([["ada_x", "me", false]]);
  const id = await model.createDraft("断网时写的");
  const draft = model.sources.studio.getSnapshot().drafts.find((d) => d.id === id);
  expect(draft?.targets).toEqual([{ platform: "x", owner: "me", account: "x-ada" }]);
});

test("connecting an account writes the person's row", async () => {
  const x = fakeX([]);
  const { device, model, xOf } = open(x);
  await device.settle();
  await model.connectPlatform("x", { kind: "password", handle: "ada_x", secret: "s" });
  await device.settle();
  const rows = await AccountTable.query(device.ctx.pod);
  expect(rows.map((r) => [r.key, r.body.handle])).toEqual([[accountKey(CITY, "x", "ada_x"), "ada_x"]]);
  expect(xOf()?.accounts.map((a) => a.handle)).toEqual(["ada_x"]);
});

test("an account the host has and no row holds (signed in through the platform's page) gets its row at the next reading", async () => {
  const x = fakeX([{ id: "x-ada", handle: "ada_x" }]);
  const { device, model } = open(x);
  await device.settle();
  await model.refreshConnections();
  await device.settle();
  expect((await AccountTable.query(device.ctx.pod)).map((r) => r.body.id)).toEqual(["x-ada"]);
});

test("disconnecting offline takes the account off at once; the host is told when it is back", async () => {
  const x = fakeX([{ id: "x-ada", handle: "ada_x" }]);
  const { device, model, xOf } = open(x);
  await device.settle();
  await model.refreshConnections();
  await device.settle();

  x.down = true;
  device.online(false);
  await model.disconnectPlatform("x", { owner: "me", id: "x-ada" });
  await device.settle();
  expect(xOf()?.accounts).toEqual([]);
  expect((await AccountTable.query(device.ctx.pod)).map((r) => r.body.leaving)).toEqual([true]);
  expect(x.accounts).toHaveLength(1);

  x.down = false;
  device.online(true);
  await model.refreshConnections();
  await device.settle();
  expect(x.accounts).toEqual([]);
  expect(await AccountTable.query(device.ctx.pod)).toEqual([]);
  expect(xOf()?.accounts).toEqual([]);
});

test("an account the host no longer holds stays listed as needing to be connected again", async () => {
  const x = fakeX([{ id: "x-ada", handle: "ada_x" }]);
  const { device, model, xOf } = open(x);
  await device.settle();
  await model.refreshConnections();
  await device.settle();

  x.accounts = [];
  await model.refreshConnections();
  await device.settle();
  expect(xOf()?.accounts.map((a) => [a.handle, a.broken])).toEqual([["ada_x", true]]);
  expect((await AccountTable.query(device.ctx.pod)).map((r) => r.body.lost)).toEqual([true]);

  // Connected again: the row is whole again.
  await model.connectPlatform("x", { kind: "password", handle: "x-ada", secret: "s" });
  await device.settle();
  expect(xOf()?.accounts.map((a) => a.broken)).toEqual([false]);
});
