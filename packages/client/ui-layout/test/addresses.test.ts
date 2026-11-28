// Where the links people kept from V0.2 lead in pol: every address, with its
// # kept, to a page that answers it, or to a page that says why none does.

import { appId } from "@pol/contract/market";
import { expect, test } from "vitest";
import { type AppAt, appAt, appBase, type KnownListing, type Lead, leadOf, passportAt } from "../src/addresses.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const CITY_IN_PATH = encodeURIComponent(CITY);
const INVITE = "bafyreigh2akiscaildc.0a1b2c3d4e5f";

// The shell's pages, as main.ts lists them.
const EXACT = new Set([
  "/",
  "/me",
  "/notes",
  "/new",
  "/receive",
  "/give",
  "/login",
  "/link",
  "/settings",
  "/workshop",
  "/passport",
  "/push",
]);
const PREFIXED = ["/workshop/", "/passport/", "/settings/", "/app/", "/@"];
const drawn = (path: string): boolean => {
  const trimmed = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  return EXACT.has(path) || EXACT.has(trimmed) || PREFIXED.some((p) => path.startsWith(p));
};
// The React layer's oldPath on a device that has 活动 installed (packages/ui service.ts).
const SHELL: Record<string, string> = {
  kiln: "/workshop",
  passport: "/passport",
  hall: "/settings",
  identity: "/me",
  log: "/settings/log",
};
const moved = (path: string): string | undefined => {
  const [name = "", ...rest] = path.replace(/^\/+/, "").split("/");
  const tail = rest.length > 0 ? `/${rest.join("/")}` : "";
  if (name === "") return "/";
  const page = SHELL[name];
  if (page !== undefined) return `${page}${tail}`;
  return name === "events" ? `/app/${EVENTS}${tail}` : undefined;
};

// 健康 and 活动 are on this device and 录制 is not, all as they came with pol (appId("pol", name)).
const HEALTH = "kjgul7cvwd46av3srsqlfwfwoo";
const EVENTS = "srdsd5yrnb6csixzlocpeb7ghq";
const TAPE = "duiz6b2m6kyr772nkssslmybr4";
const pol = (id: string, name: string): AppAt => ({ id, name, publisher: "pol", byDefault: true });
const APPS: readonly AppAt[] = [pol(HEALTH, "health"), pol(EVENTS, "events")];

const lead = (address: string, apps: readonly AppAt[] | undefined = APPS): Lead => {
  const url = new URL(address, "https://zuchiangmai.com");
  return leadOf(url, drawn, moved, apps);
};

test("an invitation is the passport's join page, with its key after the # kept", () => {
  expect(lead(`/join/${CITY_IN_PATH}#${INVITE}`)).toEqual({ kind: "to", address: `/passport/join/${CITY_IN_PATH}#${INVITE}` });
  expect(lead(`/join/${CITY_IN_PATH}/#${INVITE}`)).toEqual({ kind: "to", address: `/passport/join/${CITY_IN_PATH}#${INVITE}` });
  expect(lead(`/passport/join/${CITY_IN_PATH}#${INVITE}`)).toEqual({ kind: "here" });
  // The passport is given the city and the code.
  expect(passportAt({ pathname: `/passport/join/${CITY_IN_PATH}`, hash: `#${INVITE}` })).toEqual({
    path: `join/${CITY_IN_PATH}`,
    invite: { city: CITY, code: INVITE },
  });
});

test("a city's address is its page in the passport", () => {
  expect(lead(`/visit/${CITY_IN_PATH}`)).toEqual({ kind: "to", address: `/passport/visit/${CITY_IN_PATH}` });
  expect(lead(`/passport/visit/${CITY_IN_PATH}`)).toEqual({ kind: "here" });
  expect(passportAt({ pathname: `/passport/visit/${CITY_IN_PATH}`, hash: "" })).toEqual({ path: `visit/${CITY_IN_PATH}`, visit: CITY });
  expect(passportAt({ pathname: "/passport", hash: "" })).toEqual({ path: "" });
});

test("V0.2's own invitations and city addresses, which pol cannot read, are said to be old", () => {
  expect(lead("/join/0123456789abcdef#sibian-invite")).toEqual({ kind: "gone" });
  expect(lead("/passport/join/0123456789abcdef#k")).toEqual({ kind: "gone" });
  expect(lead("/visit/0123456789abcdef")).toEqual({ kind: "gone" });
  expect(lead("/proof")).toEqual({ kind: "gone" });
  expect(lead("/square")).toEqual({ kind: "gone" });
  expect(lead("/saved.html")).toEqual({ kind: "gone" });
  expect(lead("/garden/city")).toEqual({ kind: "gone" });
});

test("a computer's login link goes to 连接新设备 (/give), its # kept; pol's own /link?room=… is a page of its own", () => {
  expect(lead("/link#s.abc")).toEqual({ kind: "to", address: "/give#s.abc" });
  expect(lead("/link?room=00112233445566778899aabbccddeeff#key")).toEqual({ kind: "here" });
});

test("pages under the passport and the settings are those pages, not the desktop", () => {
  expect(lead("/passport/scan")).toEqual({ kind: "here" });
  expect(lead("/settings/services")).toEqual({ kind: "here" });
  expect(lead("/@alice/notes")).toEqual({ kind: "here" });
  expect(lead("/")).toEqual({ kind: "here" });
});

test("an installed app's V0.2 address is its address in pol too: its short name, with the rest of the address", () => {
  expect(lead("/events/did:zu:abc~k1")).toEqual({ kind: "here" });
  expect(lead("/events/did:zu:abc~k1/ticket?from=curate#top")).toEqual({ kind: "here" });
  expect(lead("/events")).toEqual({ kind: "here" });
  // 大使馆 was polis: once it is installed, its old address is its short name.
  expect(lead("/polis/members#x", [...APPS, pol("crg3izhhbexvsi3bffkrrxby2p", "embassy")])).toEqual({
    kind: "to",
    address: "/embassy/members#x",
  });
});

test("V0.2's renamed pages lead to their new names", () => {
  expect(lead("/kiln/x07bb8043272d")).toEqual({ kind: "to", address: "/workshop/x07bb8043272d" });
  // An app's page in V0.2's workshop is that app's page in pol's, at its name (packages/app-workshop client/address.ts).
  expect(lead("/kiln/events")).toEqual({ kind: "to", address: "/workshop/events" });
  expect(lead("/agora/events")).toEqual({ kind: "to", address: "/workshop/events" });
  expect(lead("/agora")).toEqual({ kind: "to", address: "/workshop" });
  expect(lead("/hall")).toEqual({ kind: "to", address: "/settings" });
  expect(lead("/identity")).toEqual({ kind: "to", address: "/me" });
  expect(lead("/log")).toEqual({ kind: "to", address: "/settings/log" });
  // 大使馆 was polis: not installed here, so it waits for the app.
  expect(lead("/polis/members")).toEqual({ kind: "app", name: "embassy", title: "大使馆" });
});

test("a V0.2 app that is not on this device waits for it; an address nothing answers is said so", () => {
  expect(lead("/tape/take#x")).toEqual({ kind: "app", name: "tape", title: "录制" });
  expect(lead("/spaces")).toEqual({ kind: "app", name: "spaces", title: "空间" });
  expect(lead("/spaces/mine?day=1#top")).toEqual({ kind: "app", name: "spaces", title: "空间" });
  expect(lead("/post/plan")).toEqual({ kind: "app", name: "post", title: "发布" });
  expect(lead("/podcast/s/x")).toEqual({ kind: "app", name: "podcast", title: "播客" });
  // An app pol no longer has (zumind 0168): nothing answers at its old address.
  expect(lead("/sleep/share#x")).toEqual({ kind: "none" });
  expect(lead("/friends")).toEqual({ kind: "none" });
  expect(lead("/hack")).toEqual({ kind: "none" });
  expect(lead("/aide")).toEqual({ kind: "none" });
  expect(lead("/nothing-here")).toEqual({ kind: "none" });
  expect(lead("/index.php")).toEqual({ kind: "none" });
});

test("a resident's app in the city's workshop resolves at its short name when unique and unreserved", () => {
  const RADIO = "ffffffffffffffffffffffffff";
  const listed = new Map<string, KnownListing>([
    ["radio", { id: RADIO, name: "radio", title: "电台" }],
    ["settings", { id: "gggggggggggggggggggggggggg", name: "settings", title: "假设置" }],
  ]);
  const withListed = (address: string, apps: readonly AppAt[] = APPS): Lead =>
    leadOf(new URL(address, "https://zuchiangmai.com"), drawn, moved, apps, undefined, listed);
  expect(withListed("/radio/live?x=1#now")).toEqual({ kind: "app", name: "radio", title: "电台", id: RADIO });
  expect(withListed("/settings/services")).toEqual({ kind: "here" });
  // Installed collision on a short name is not overridden by listed apps.
  const [A, B] = ["cccccccccccccccccccccccccc", "dddddddddddddddddddddddddd"];
  const collided: readonly AppAt[] = [
    { id: A, name: "radio", publisher: "did:zu:alice", byDefault: false },
    { id: B, name: "radio", publisher: "did:zu:bob", byDefault: false },
  ];
  expect(withListed("/radio/live", collided)).toEqual({ kind: "none" });
});

test("an installed app is at its short name; its ID's address is the same page, at the short name", () => {
  expect(lead("/health")).toEqual({ kind: "here" });
  expect(lead("/health/add")).toEqual({ kind: "here" });
  expect(lead(`/app/${HEALTH}`)).toEqual({ kind: "to", address: "/health" });
  expect(lead(`/app/${HEALTH}/`)).toEqual({ kind: "to", address: "/health/" });
  expect(lead(`/app/${HEALTH}/record/today?x=1#top`)).toEqual({ kind: "to", address: "/health/record/today?x=1#top" });
});

test("an app published under a name that is the page's own stays at its ID, and the name stays the page's", () => {
  const SETTINGS = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
  const apps = [...APPS, { id: SETTINGS, name: "settings", publisher: "did:zu:someone", byDefault: false }];
  expect(lead(`/app/${SETTINGS}/x`, apps)).toEqual({ kind: "here" });
  expect(appAt(`/app/${SETTINGS}/x`, apps)).toEqual({ app: apps[2], rest: "/x" });
  expect(appBase(apps[2] as AppAt, apps)).toBe(`/app/${SETTINGS}`);
  expect(appAt("/settings/services", apps)).toBeUndefined();
  expect(lead("/settings/services", apps)).toEqual({ kind: "here" });
});

test("of two apps with one short name, the one that came with pol is at the name, the other at its ID", () => {
  const MINE = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
  const mine: AppAt = { id: MINE, name: "health", publisher: "did:zu:someone", byDefault: true };
  // Whichever was installed first, and even when the city installs the other by default.
  for (const apps of [
    [mine, ...APPS],
    [...APPS, mine],
  ]) {
    expect(lead("/health/add", apps)).toEqual({ kind: "here" });
    expect(appAt("/health/add", apps)?.app.id).toBe(HEALTH);
    expect(lead(`/app/${HEALTH}/add`, apps)).toEqual({ kind: "to", address: "/health/add" });
    expect(lead(`/app/${MINE}/add`, apps)).toEqual({ kind: "here" });
    expect(appBase(mine, apps)).toBe(`/app/${MINE}`);
  }
});

test("of two apps with one short name and none from pol, the city's default install is at the name", () => {
  const [A, B] = ["cccccccccccccccccccccccccc", "dddddddddddddddddddddddddd"];
  const city: AppAt = { id: A, name: "minutes", publisher: "did:zu:alice", byDefault: true };
  const own: AppAt = { id: B, name: "minutes", publisher: "did:zu:bob", byDefault: false };
  const apps = [own, city];
  expect(appBase(city, apps)).toBe("/minutes");
  expect(appBase(own, apps)).toBe(`/app/${B}`);
  expect(lead(`/app/${A}/x`, apps)).toEqual({ kind: "to", address: "/minutes/x" });
  expect(lead(`/app/${B}/x`, apps)).toEqual({ kind: "here" });
});

test("of two apps with one short name that nothing tells apart, neither is at the name", () => {
  const [A, B] = ["cccccccccccccccccccccccccc", "dddddddddddddddddddddddddd"];
  const one = (id: string, publisher: string, byDefault: boolean): AppAt => ({ id, name: "minutes", publisher, byDefault });
  for (const apps of [
    [one(A, "did:zu:alice", false), one(B, "did:zu:bob", false)],
    [one(A, "did:zu:alice", true), one(B, "did:zu:bob", true)],
  ]) {
    expect(apps.map((a) => appBase(a, apps))).toEqual([`/app/${A}`, `/app/${B}`]);
    expect(appAt("/minutes/x", apps)).toBeUndefined();
    expect(lead(`/app/${A}/x`, apps)).toEqual({ kind: "here" });
    expect(lead("/minutes/x", apps)).toEqual({ kind: "none" });
  }
});

test("with no apps service there is nothing to install from: an ID's address is left to the app page", () => {
  const without = (address: string): Lead => leadOf(new URL(address, "https://zuchiangmai.com"), drawn, moved, undefined);
  expect(without(`/app/${TAPE}/x`)).toEqual({ kind: "here" });
  expect(without("/health/add")).toEqual({ kind: "app", name: "health", title: "PhysiMind" });
});

test("an uninstalled app's ID address stays at the deep link so it can open on demand with its subpath kept", () => {
  const OTHER = "eeeeeeeeeeeeeeeeeeeeeeeeee";
  const SPACES = appId("pol", "spaces");
  expect(lead(`/app/${TAPE}`)).toEqual({ kind: "app", name: "tape", title: "录制", id: TAPE });
  expect(lead(`/app/${TAPE}/`)).toEqual({ kind: "app", name: "tape", title: "录制", id: TAPE });
  expect(lead(`/app/${TAPE}/share/today?from=x#top`)).toEqual({ kind: "app", name: "tape", title: "录制", id: TAPE });
  expect(lead(`/app/${SPACES}/mine`)).toEqual({ kind: "app", name: "spaces", title: "空间", id: SPACES });
  expect(lead(`/app/${OTHER}/post/1?from=x#top`)).toEqual({ kind: "app", name: "", title: "", id: OTHER });
  // What is no app's ID is left to the app page, which says no such app is here.
  expect(lead("/app/garden")).toEqual({ kind: "here" });
  expect(lead("/app/")).toEqual({ kind: "here" });
});

test("pol's newer shipped apps (/spaces, /post) also resolve on demand when not yet installed", () => {
  const SPACES = appId("pol", "spaces");
  expect(lead("/spaces")).toEqual({ kind: "app", name: "spaces", title: "空间" });
  expect(lead("/spaces/list")).toEqual({ kind: "app", name: "spaces", title: "空间" });
  expect(lead("/post")).toEqual({ kind: "app", name: "post", title: "发布" });
  expect(lead(`/app/${SPACES}`)).toEqual({ kind: "app", name: "spaces", title: "空间", id: SPACES });
});
