import type { HeldRecord } from "@pol/contract/records";
import { blobRef, bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { profileModel } from "../src/profile.ts";

const CITY = "did:zu:city";
const ME = "did:zu:me";
const OTHER = "did:zu:other";

function fakeStore(initial: { by?: string; to?: string; type: string; key: string; at?: number; body: ValueMap }[] = []) {
  const rows = new Map<string, HeldRecord>();
  const removed: { type: string; key: string; to?: string }[] = [];
  const written: { type: string; key: string; to?: string; body: ValueMap; confirmed?: boolean }[] = [];
  let clock = 1000;
  const pathKey = (by: string, type: string, key: string): string => `${by}\u0000${type}\u0000${key}`;
  const putRow = (by: string, to: string | undefined, type: string, key: string, at: number, body: ValueMap): Header => {
    const header: Header = {
      $type: "record",
      v: 1,
      by,
      ...(to === undefined ? {} : { to }),
      type,
      key,
      at,
      prev: [],
      body: bodyCid(body),
      pub: "zpub",
      sig: new Uint8Array(64),
    };
    rows.set(pathKey(by, type, key), { cid: recordCid(header), header, body, pending: true });
    return header;
  };
  for (const r of initial) putRow(r.by ?? ME, r.to ?? CITY, r.type, r.key, r.at ?? clock++, r.body);
  return {
    rows,
    removed,
    written,
    offlineConfirm: false,
    async query(q: { by?: string; to?: string; type?: string; key?: string }) {
      return [...rows.values()].filter(
        (r) =>
          (q.by === undefined || r.header.by === q.by) &&
          (q.to === undefined || r.header.to === q.to) &&
          (q.type === undefined || r.header.type === q.type) &&
          (q.key === undefined || r.header.key === q.key),
      );
    },
    async write(rec: { type: string; key: string; to?: string; body: ValueMap; confirmed?: boolean }) {
      if (rec.confirmed && this.offlineConfirm) throw Object.assign(new Error("offline"), { word: "offline" });
      written.push(rec);
      return putRow(ME, rec.to, rec.type, rec.key, clock++, rec.body);
    },
    async remove(rec: { type: string; key: string; to?: string }) {
      removed.push(rec);
      rows.delete(pathKey(ME, rec.type, rec.key));
      return {
        $type: "record" as const,
        v: 1 as const,
        by: ME,
        ...(rec.to === undefined ? {} : { to: rec.to }),
        type: rec.type,
        key: rec.key,
        at: clock++,
        prev: [],
        body: null,
        pub: "zpub",
        sig: new Uint8Array(64),
      };
    },
    async verify() {
      return true;
    },
  };
}

test("saveNickname, saveAvatar, and clearAvatar work offline while preserving existing site/card fields", async () => {
  const store = fakeStore([
    {
      type: "site/card",
      key: "card",
      body: {
        name: "旧昵称",
        bio: "本地优先",
        links: [{ label: "GitHub", url: "https://github.com/ada" }],
        direction: "分布式系统",
      },
    },
  ]);
  store.offlineConfirm = true;
  let refreshes = 0;
  const profile = profileModel({
    did: () => ME,
    city: () => CITY,
    currentHandle: () => "ada",
    store: () => store,
    files: () => ({
      async put(bytes: Uint8Array, type: string) {
        const ref = blobRef(bytes, type);
        return { cid: ref.ref.toString(), size: bytes.length, type, ref };
      },
    }),
    garden: () => undefined,
    refresh: async () => {
      refreshes += 1;
    },
  });

  expect(await profile.readCard(ME)).toEqual({
    nickname: "旧昵称",
    avatar: null,
  });

  await profile.saveNickname("阿达");
  const afterName = (await store.query({ by: ME, to: CITY, type: "site/card", key: "card" }))[0]?.body;
  expect(afterName).toEqual({
    name: "阿达",
    bio: "本地优先",
    links: [{ label: "GitHub", url: "https://github.com/ada" }],
    direction: "分布式系统",
  });

  const png = new Uint8Array([137, 80, 78, 71]);
  await profile.saveAvatar(png, "image/png");
  const afterAvatar = await profile.readCard(ME);
  expect(afterAvatar.nickname).toBe("阿达");
  expect(afterAvatar.avatar && "file" in afterAvatar.avatar ? afterAvatar.avatar.file.mime : "").toBe("image/png");

  await profile.saveNickname("   ");
  const afterClearName = await profile.readCard(ME);
  expect(afterClearName.nickname).toBeNull();
  expect(afterClearName.avatar).not.toBeNull();

  await profile.clearAvatar();
  const afterClearAvatar = (await store.query({ by: ME, to: CITY, type: "site/card", key: "card" }))[0]?.body;
  expect(afterClearAvatar).toEqual({
    name: "",
    bio: "本地优先",
    links: [{ label: "GitHub", url: "https://github.com/ada" }],
    direction: "分布式系统",
  });
  expect(refreshes).toBe(4);
});

test("clearing both nickname and avatar on an otherwise empty card retracts site/card cleanly", async () => {
  const store = fakeStore();
  const profile = profileModel({
    did: () => ME,
    city: () => CITY,
    currentHandle: () => "ada",
    store: () => store,
    files: () => ({
      async put(bytes: Uint8Array, type: string) {
        const ref = blobRef(bytes, type);
        return { cid: ref.ref.toString(), size: bytes.length, type, ref };
      },
    }),
    garden: () => undefined,
    refresh: async () => {},
  });

  await profile.saveAvatar(new Uint8Array([1, 2, 3]), "image/webp");
  expect((await profile.readCard(ME)).nickname).toBeNull();
  expect((await profile.readCard(ME)).avatar).not.toBeNull();

  await profile.clearAvatar();
  expect(await store.query({ by: ME, to: CITY, type: "site/card", key: "card" })).toEqual([]);
  expect(store.removed).toEqual([{ type: "site/card", key: "card", to: CITY }]);
});

test("checkHandle and saveHandle validate format, check availability, confirm new handle, and retract previous handle", async () => {
  const store = fakeStore([{ type: "garden/name", key: "old-name", body: {} }]);
  const holders = new Map<string, string>([
    ["old-name", ME],
    ["taken-name", OTHER],
  ]);
  const forgotten: string[] = [];
  let handleNow: string | null = "old-name";
  let online = true;

  const profile = profileModel({
    did: () => ME,
    city: () => CITY,
    currentHandle: () => handleNow,
    store: () => store,
    files: () => undefined,
    garden: () => ({
      async find(name: string) {
        if (!online) throw new Error("offline");
        return holders.get(name);
      },
      forget(did: string) {
        forgotten.push(did);
      },
    }),
    refresh: async () => {},
  });

  expect(await profile.checkHandle("A")).toBe("bad");
  expect(await profile.checkHandle("-bad")).toBe("bad");
  expect(await profile.checkHandle("old-name")).toBe("free");
  expect(await profile.checkHandle("taken-name")).toBe("taken");
  expect(await profile.checkHandle("new-name")).toBe("free");

  online = false;
  expect(await profile.checkHandle("fresh-name")).toBe("unknown");
  store.offlineConfirm = true;
  await expect(profile.saveHandle("new-name")).rejects.toMatchObject({ word: "offline" });

  online = true;
  store.offlineConfirm = false;
  await profile.saveHandle("new-name");
  handleNow = "new-name";
  expect(store.written).toEqual([{ type: "garden/name", key: "new-name", to: CITY, body: {}, confirmed: true }]);
  expect(store.removed).toEqual([{ type: "garden/name", key: "old-name", to: CITY }]);
  expect(forgotten).toEqual([ME]);
});
