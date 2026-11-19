// What a person had on their V0.2 desktop, read from their own install and
// uninstall records as V0.2 read them (src/old-apps.ts). The records carry
// V0.2's own signatures, by fresh keys.

import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { expect, test } from "vitest";
import type { Line } from "../src/corpus.ts";
import { oldApps } from "../src/old-apps.ts";
import { identityOf, signV3 } from "../src/v02.ts";

function person() {
  const signer = secretKeySigner(randomSecretKey());
  return { signer, id: identityOf(`did:key:${signer.pub}`) };
}

test("the apps a person installed and did not remove are kept, the ones they removed last are removed, in time order", async () => {
  const me = person();
  const other = person();
  let at = 1_760_000_000_000;
  const rec = async (who: ReturnType<typeof person>, type: string, body: Record<string, unknown>): Promise<Line> => {
    at += 1_000;
    const signed = await signV3(who.signer, { v: 3, type, by: who.id, key: `did:key:${who.signer.pub}`, deps: [], links: [], body, at });
    return { tag: `me:${who.id.slice(0, 16)}`, raw: JSON.stringify(signed) };
  };
  const good = await rec(me, "os/install", { app: "tape" });
  const lines = [
    await rec(me, "os/install", { app: "health" }),
    await rec(me, "os/install", { app: "aide" }),
    await rec(me, "os/uninstall", { app: "aide" }),
    await rec(me, "os/uninstall", { app: "live" }),
    await rec(me, "os/uninstall", { app: "clock" }),
    await rec(me, "os/install", { app: "clock" }),
    // An id V0.2 renamed counts for the id it has now.
    await rec(me, "os/install", { app: "door" }),
    // Another shell's desktop with the same key is not this one.
    await rec(me, "os/install", { app: "site", shell: "person-os" }),
    // Someone else's installs are theirs.
    await rec(other, "os/install", { app: "sleep" }),
    // A line whose body was changed after signing does not verify, and counts for nothing.
    { tag: good.tag, raw: good.raw.replace('"tape"', '"hack"') },
  ];
  expect(oldApps(lines, me.id)).toEqual({ kept: ["clock", "garden", "health"], removed: ["aide", "live"] });
  expect(oldApps([], me.id)).toEqual({ kept: [], removed: [] });
});

test("an app V0.2 split out of another is kept for whoever has its records, unless they installed or removed it themselves", async () => {
  const me = person();
  let at = 1_760_000_000_000;
  const rec = async (type: string, body: Record<string, unknown>): Promise<Line> => {
    at += 1_000;
    const signed = await signV3(me.signer, { v: 3, type, by: me.id, key: `did:key:${me.signer.pub}`, deps: [], links: [], body, at });
    return { tag: `me:${me.id.slice(0, 16)}`, raw: JSON.stringify(signed) };
  };
  const lines = [
    // Records of the types 录制, 布告栏 and 友人 took over: those apps were on this desktop without a word.
    await rec("tape/take", { title: "t" }),
    await rec("notice/post", { text: "n" }),
    await rec("link/know", {}),
    // 友人 was removed by the person: their word stands.
    await rec("os/uninstall", { app: "friends" }),
    // A record another shell signed with the same key brings nothing.
    await rec("site/tree", { shell: "person-os" }),
  ];
  expect(oldApps(lines, me.id)).toEqual({ kept: ["bulletin", "tape"], removed: ["friends"] });
});
