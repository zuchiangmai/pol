// @vitest-environment happy-dom
//
// Regression test for the reload race in UiIdentityService:
// upgrade.resume() must run after keys.load() unlocks ctx.keys in [Service.init],
// otherwise resume() sees ctx.keys.did() === undefined and wipes the saved upgrade/steps table.

import { KeyService } from "@pol/device";
import { type Table, upgradeModel } from "@pol/upgrade/model";
import { publicKeyOf, randomSecretKey, toMultikey } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { Held } from "../src/keys.ts";

const CITY = "did:zu:citycitycitycitycity";
const OLD_ID = "a".repeat(64);
const SECRET = randomSecretKey();
const DID = "did:zu:bc57kuynij5us2z5llvflxqm";

const heldState = vi.hoisted(() => ({ current: undefined as Held | undefined, delayMs: 25 }));

vi.mock("../src/keys.ts", () => ({
  keysHere: () => ({
    load: async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, heldState.delayMs));
      return heldState.current;
    },
    save: async (h: Held) => {
      heldState.current = h;
    },
    forget: async () => {
      heldState.current = undefined;
    },
  }),
}));

vi.mock("@pol/upgrade/device", async (original) => ({ ...(await original<object>()), listOld: async () => [] }));

import UiIdentityService from "../src/index.ts";

let root: Context | undefined;

afterEach(async () => {
  heldState.current = undefined;
  await root?.fiber.dispose();
  root = undefined;
});

test("UiIdentityService resumes upgrade only after keys.load() unlocks ctx.keys, preserving saved upgrade/steps", async () => {
  heldState.current = { did: DID, secret: SECRET };
  const pub = toMultikey(publicKeyOf(SECRET));

  let savedTable: Table | undefined = {
    v: 1,
    city: CITY,
    old: { id: OLD_ID, name: "Logan" },
    outcome: "new",
    did: DID,
    made: true,
    preview: {
      id: OLD_ID,
      name: "Logan",
      member: true,
      roles: [],
      records: 0,
      waiting: 0,
      office: 0,
      link: { state: "linked", did: DID, key: pub },
    },
    steps: {
      identity: { state: "done", detail: { did: DID, made: true, link: "linked" }, at: 1 },
      name: { state: "waiting", detail: { why: "none" }, at: 1 },
      standing: { state: "done", detail: { member: true, expected: [], resident: true, roles: [], given: [] }, at: 1 },
      records: { state: "done", detail: { written: 0, total: 0, waiting: 0, last: 0 }, at: 1 },
    },
  };

  root = new Context();
  await root.plugin(KeyService, { sensitive: [] });
  // Minimal stubs for UiIdentityService's injected services.
  for (const name of ["uiCity", "layout", "slots", "upgrade"] as const) root.provide(name);
  root.set("uiCity", { did: CITY, city: { getSnapshot: () => ({ name: "测试城" }), subscribe: () => () => {} } } as never);
  root.set("layout", { go: () => {}, panelInfo: { getSnapshot: () => ({ activePanelId: "shell.home" }) } } as never);
  root.set("slots", { entriesOfSlot: () => [] } as never);

  const resumedWithDid: (string | undefined)[] = [];
  let modelRef: ReturnType<typeof upgradeModel> | undefined;
  root.set("upgrade", {
    listOld: async () => [],
    model: () => {
      const m = upgradeModel({
        city: CITY,
        submit: async () => {},
        isCurrentKey: async () => true,
        keep: async () => {},
        olds: async () => [],
        readOld: async () => [],
        me: () => {
          const did = root?.get("keys")?.did();
          return did ? { did, pub } : undefined;
        },
        upgrade: {
          find: async () => ({ verified: [], reached: true, claims: [] }),
          link: async () => true,
          ownLink: async () => "sent",
          ownLinks: async () => [OLD_ID],
          linkStatus: async () => ({ state: "linked", did: DID, key: pub }),
          preview: async () => savedTable?.preview,
          standing: async () => ({ loaded: true, roster: { member: true, roles: [] }, resident: true, roles: [], given: [], asked: "no" }),
          join: async () => "resident",
          nameOf: async () => undefined,
          holderOf: async () => undefined,
          takeName: async () => true,
          fromHost: async () => [],
          carryOver: async () => ({ written: 0, same: 0, plan: { done: [], waiting: [] }, forOffice: [] }),
        },
        table: {
          load: async () => savedTable,
          save: async (t) => {
            savedTable = t;
          },
        },
        online: () => true,
        later: () => () => {},
        now: () => 2,
      });
      modelRef = m;
      const origResume = m.resume.bind(m);
      return {
        ...m,
        async resume() {
          resumedWithDid.push(root?.get("keys")?.did());
          return origResume();
        },
      };
    },
  } as never);

  await root.plugin(UiIdentityService, { directory: "https://directory.test", dev: false, host: "https://city.test" });
  await vi.waitFor(() => expect(resumedWithDid).toHaveLength(1));

  // resume() saw the unlocked DID rather than undefined, so the saved table was preserved instead of wiped.
  expect(resumedWithDid).toEqual([DID]);
  expect(savedTable).toBeDefined();
  expect(savedTable?.did).toBe(DID);
  expect(modelRef?.getSnapshot().old?.id).toBe(OLD_ID);
  expect(modelRef?.getSnapshot().steps.find((s) => s.id === "name")).toMatchObject({ state: "waiting", detail: { why: "none" } });
});
