// Where the links people kept from V0.2 lead in pol: every address, with its
// # kept, to a page that answers it, or to a page that says why none does.

import { expect, test } from "vitest";
import { type Lead, leadOf, passportAt } from "../src/shell/addresses.ts";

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
  return name === "events" ? `/app/EVENTSID${tail}` : undefined;
};

// 健康 is on this device and 睡眠 is not, both as they came with pol (appId("pol", name)).
const HEALTH = "kjgul7cvwd46av3srsqlfwfwoo";
const SLEEP = "jieripk3ql77zkjg4cm4rsk6b4";
const installed = (id: string): boolean => id === HEALTH || id === "EVENTSID";

const lead = (address: string): Lead => {
  const url = new URL(address, "https://zuchiangmai.com");
  return leadOf(url, drawn, moved, installed);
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

test("a computer's login link goes to 交给另一台设备, its # kept; pol's own /link?room=… is a page of its own", () => {
  expect(lead("/link#s.abc")).toEqual({ kind: "to", address: "/give#s.abc" });
  expect(lead("/link?room=00112233445566778899aabbccddeeff#key")).toEqual({ kind: "here" });
});

test("pages under the passport and the settings are those pages, not the desktop", () => {
  expect(lead("/passport/scan")).toEqual({ kind: "here" });
  expect(lead("/settings/services")).toEqual({ kind: "here" });
  expect(lead("/@alice/notes")).toEqual({ kind: "here" });
  expect(lead("/app/EVENTSID/x")).toEqual({ kind: "here" });
  expect(lead("/")).toEqual({ kind: "here" });
});

test("an installed app's V0.2 address is the app, with the rest of the address kept", () => {
  expect(lead("/events/did:zu:abc~k1")).toEqual({ kind: "to", address: "/app/EVENTSID/did:zu:abc~k1" });
  expect(lead("/events/did:zu:abc~k1/ticket?from=curate#top")).toEqual({
    kind: "to",
    address: "/app/EVENTSID/did:zu:abc~k1/ticket?from=curate#top",
  });
  expect(lead("/events")).toEqual({ kind: "to", address: "/app/EVENTSID" });
});

test("V0.2's renamed pages lead to their new names", () => {
  expect(lead("/kiln/x07bb8043272d")).toEqual({ kind: "to", address: "/workshop/x07bb8043272d" });
  // An app's page in V0.2's workshop is that app's page in pol's, at its name (shell/workshop.ts).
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
  expect(lead("/sleep/share#x")).toEqual({ kind: "app", name: "sleep", title: "睡眠" });
  expect(lead("/friends")).toEqual({ kind: "app", name: "friends", title: "友人" });
  expect(lead("/nothing-here")).toEqual({ kind: "none" });
  expect(lead("/index.php")).toEqual({ kind: "none" });
});

test("an installed app's own address is the app", () => {
  expect(lead(`/app/${HEALTH}`)).toEqual({ kind: "here" });
  expect(lead(`/app/${HEALTH}/record/today?x=1#top`)).toEqual({ kind: "here" });
});

test("an app's own address on a device without it is its page in the workshop, where it is installed", () => {
  expect(lead(`/app/${SLEEP}`)).toEqual({ kind: "to", address: `/workshop/app/${SLEEP}` });
  expect(lead(`/app/${SLEEP}/`)).toEqual({ kind: "to", address: `/workshop/app/${SLEEP}` });
  // What follows the ID is the app's own, and the workshop's page takes the ID alone.
  expect(lead(`/app/${SLEEP}/share/today?from=x#top`)).toEqual({ kind: "to", address: `/workshop/app/${SLEEP}` });
  // What is no app's ID is left to the app page, which says no such app is here.
  expect(lead("/app/garden")).toEqual({ kind: "here" });
  expect(lead("/app/")).toEqual({ kind: "here" });
});
