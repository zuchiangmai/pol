// What 友人 hands to the view that came with pol (V0.2's friends): the people
// around me by which halves are signed, read from the records and answered
// at once; a scanned code signs only my own half.

import { start } from "@pol/app-kit/testing";
import { type FriendsApi, meetCode, readMeetCode } from "@pol/app-kit/views/friends";
import { expect, test } from "vitest";
import * as friends from "../src/index.ts";

const ME = "did:zu:me";
const OTHER = "did:zu:other";
const THIRD = "did:zu:third";
const CITY = "did:zu:city";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const apiOn = (device: ReturnType<typeof start>): FriendsApi => {
  const shown = device.shown();
  expect(shown?.view).toBe("friends");
  return shown?.api as FriendsApi;
};

test("the circle answers at once, from what it has read: who signed which half", async () => {
  const device = start(friends, { me: ME, residents: [ME, OTHER] });
  const api = apiOn(device);
  // Before anything is read: nobody, and no waiting.
  expect(api.people()).toEqual([]);
  expect(api.city()).toBeNull();

  device.seed(ME, { type: "link/know", key: OTHER, to: CITY, at: 1000, body: { where: "集市" } });
  device.seed(OTHER, { type: "link/know", key: ME, to: CITY, at: 2000, body: {} });
  device.seed(THIRD, { type: "link/know", key: ME, to: CITY, at: 3000, body: {} });
  // A third person cannot sign for two others, and a record naming its own signer is nobody's half.
  device.seed(THIRD, { type: "link/know", key: OTHER, to: CITY, body: {} });
  device.seed(OTHER, { type: "link/know", key: OTHER, to: CITY, body: {} });
  let changes = 0;
  api.watch(() => changes++);
  api.load();
  await settle();

  expect(changes).toBeGreaterThan(0);
  expect(api.city()).toEqual({ id: CITY, name: "本城" });
  const byId = new Map(api.people().map((p) => [p.id, p]));
  expect(byId.get(OTHER)).toMatchObject({ mine: true, theirs: true, since: 1000, where: "集市" });
  expect(byId.get(THIRD)).toMatchObject({ mine: false, theirs: true, since: 3000, where: "" });
  expect(byId.size).toBe(2);

  // Groups by where we met; those with no place, living here, under the city's name.
  expect(api.groups(api.people()).map((g) => [g.label, g.people.map((p) => p.id)])).toEqual([
    ["集市", [OTHER]],
    ["", [THIRD]],
  ]);
  expect(api.inCity(OTHER)).toBe(true);
  expect(api.inCity(THIRD)).toBe(false);
  expect(api.relation(OTHER).cities).toEqual([{ id: CITY, name: "本城" }]);
  expect(api.profile(OTHER)).toEqual({});
});

test("confirming signs my half once; forgetting takes back mine and leaves theirs", async () => {
  const device = start(friends, { me: ME });
  const api = apiOn(device);
  device.seed(OTHER, { type: "link/know", key: ME, to: CITY, body: {} });
  api.load();
  await settle();

  expect(await api.know(OTHER)).toBe(true);
  expect(await api.know(OTHER)).toBe(false);
  const mine = device.records("link/know").filter((r) => r.header.by === ME);
  expect(mine).toHaveLength(1);
  expect(mine[0]?.header).toMatchObject({ key: OTHER, to: CITY });
  expect(mine[0]?.body).toEqual({ where: "本城" });
  expect(api.people()[0]).toMatchObject({ id: OTHER, mine: true, theirs: true });

  // Saying again where we met does not move when we met.
  const since = api.people()[0]?.since;
  device.tick(60_000);
  await api.where(OTHER, "  河边  ");
  expect(api.people()[0]).toMatchObject({ where: "河边", since });

  await api.forget(OTHER);
  expect(device.records("link/know").map((r) => r.header.by)).toEqual([OTHER]);
  expect(api.people()[0]).toMatchObject({ mine: false, theirs: true });
  // Without my half there is nowhere to say where we met: it would sign one.
  await expect(api.where(OTHER, "河边")).rejects.toThrow();
  expect(device.records("link/know")).toHaveLength(1);
});

test("a scanned code signs my half for its owner; a receipt names theirs, which counts once it is held here", async () => {
  const device = start(friends, { me: ME });
  const api = apiOn(device);
  api.load();
  await settle();

  // My code: who I am and where; no half yet for anyone.
  expect(api.card()).toEqual({ did: ME, city: CITY });
  expect(readMeetCode(meetCode({ did: ME, city: CITY }))).toEqual({ did: ME, city: CITY });

  expect(await api.meet({ did: ME, city: CITY })).toEqual({ err: "self" });
  expect(await api.meet({ did: OTHER, city: "did:zu:elsewhere" })).toEqual({ err: "elsewhere" });
  expect(device.records()).toHaveLength(0);

  expect(await api.meet({ did: OTHER, city: CITY })).toEqual({ them: OTHER });
  const [mine] = device.records("link/know");
  expect(mine?.header).toMatchObject({ by: ME, key: OTHER });
  // Now my code for them is a receipt: it names my half.
  expect(api.card(OTHER)).toEqual({ did: ME, city: CITY, half: mine?.cid.toString() });

  // The other person scans it: their app signs their half. Mine reaches them as any record does.
  device.as(OTHER);
  api.load();
  await settle();
  expect(await api.meet({ did: ME, city: CITY, half: mine?.cid.toString() ?? "" })).toEqual({ them: ME });
  expect(api.people()[0]).toMatchObject({ id: ME, mine: true, theirs: true });

  // A receipt whose half is held here and is not the shower's, naming the scanner, is refused.
  device.as(THIRD);
  api.load();
  await settle();
  expect(await api.meet({ did: OTHER, city: CITY, half: mine?.cid.toString() ?? "" })).toEqual({ err: "bad" });
});

test("both halves coming to stand is told; handing over is not carried", async () => {
  const device = start(friends, { me: ME });
  const api = apiOn(device);
  await api.know(OTHER);
  const met: string[] = [];
  api.onMet((who) => met.push(who));
  device.seed(OTHER, { type: "link/know", key: ME, to: CITY, body: {} });
  api.load();
  await settle();
  expect(met).toEqual([OTHER]);
  await expect(api.handOver(OTHER)).rejects.toThrow("handing over is not carried yet");
  expect(api.waiting(OTHER)).toBe(false);
});

test("a half written with no way to the city is kept and waits", async () => {
  const device = start(friends, { me: ME, offline: true });
  const api = apiOn(device);
  api.load();
  await settle();
  await api.know(OTHER);
  expect(api.people()[0]).toMatchObject({ id: OTHER, mine: true, pending: true });
  device.online(true);
  await settle();
  expect(api.people()[0]).toMatchObject({ pending: false });
});

test("the name I give is kept on this device only", async () => {
  const device = start(friends, { me: ME });
  const api = apiOn(device);
  await api.pet(OTHER, " 老友 ");
  expect(api.petOf(OTHER)).toBe("老友");
  expect(device.kept.get(`name/pet\u0000${OTHER}`)).toEqual({ name: "老友" });
  expect(device.records()).toHaveLength(0);
  await expect(api.pet(OTHER, "字".repeat(41))).rejects.toThrow();
});

test("a code is read for its shape only", () => {
  expect(readMeetCode("hello")).toEqual({ err: "kind" });
  expect(readMeetCode("pol:meet:{")).toEqual({ err: "read" });
  expect(readMeetCode('pol:meet:{"d":"nobody"}')).toEqual({ err: "read" });
  expect(readMeetCode(meetCode({ did: OTHER, half: "bafyabc" }))).toEqual({ did: OTHER, half: "bafyabc" });
});
