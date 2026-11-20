// The one set of made-up data 在地传输's screens are drawn with: each
// screen's HTML is kept in this folder. Two people are nearby (the city knows
// 鲍勃 by name; Cat only by her card), and three things came in before, one
// from someone the page has no name for at all. Times are UTC; the tests run
// with the source words (zh-Hans).

export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
export const BOB = "did:zu:q4cm5j2xk7hvn3oaz6t2wbob";
export const CAT = "did:zu:q4cm5j2xk7hvn3oaz6t2wcat";
export const DAN = "did:zu:q4cm5j2xk7hvn3oaz6t2wdan";

/** What the city calls people: 鲍勃 has a space here; Cat and Dan do not. */
export const NAMES: Readonly<Record<string, string>> = { [BOB]: "鲍勃" };

/** How a person is shown when the city has no name for them: the end of their DID (packages/device names.ts shortName). */
export const short = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);

/** V0.2's os.name: the city's name for a person, else the name on their card, else the end of their DID. */
export const nameOf = (did: string, card?: string): string => NAMES[did] ?? (card || short(did));

export const BOB_AT = "bb".repeat(32);
export const CAT_AT = "cc".repeat(32);

/** The people nearby: 鲍勃 found by the place, Cat on the same network. */
export const PEERS = [
  { who: BOB, name: "Bob", endpoint: BOB_AT, how: "geo" },
  { who: CAT, name: "Cat", endpoint: CAT_AT },
] as const;

export const AT = Date.UTC(2026, 10, 18, 4);

/** What this device kept of what it sent and received, newest first: three came in, one went out (which the page does not list). */
export const HISTORY = [
  {
    id: "e4",
    dir: "out",
    at: AT + 4000,
    who: BOB,
    name: "Bob",
    kind: "text",
    file: "",
    type: "",
    size: 9,
    text: "收到了",
    via: "direct",
  },
  {
    id: "e3",
    dir: "in",
    at: AT + 3000,
    who: BOB,
    name: "Bob",
    kind: "text",
    file: "",
    type: "",
    size: 22,
    text: "你好\n这是第二行",
    via: "direct",
  },
  {
    id: "e2",
    dir: "in",
    at: AT + 2000,
    who: CAT,
    name: "Cat",
    kind: "file",
    file: "报告.pdf",
    type: "application/pdf",
    size: 2_500_000,
    text: "",
    via: "relay",
  },
  {
    id: "e1",
    dir: "in",
    at: AT + 1000,
    who: DAN,
    name: "",
    kind: "file",
    file: "a.zip",
    type: "application/zip",
    size: 900,
    text: "",
    via: "direct",
  },
] as const;

/** A picture that comes in while the page is open: its bytes stay with the page, which shows it at this address. */
export const PICTURE = { who: CAT, name: "Cat", file: "猫.png", type: "image/png", bytes: [137, 80, 78, 71], via: "direct" } as const;
export const PICTURE_URL = "blob:https://pol.invalid/picture";

/** Where the device is, when a test gives it a place: its geohash cell of 7 is w4rqqbr. */
export const SPOT = { latitude: 13.7563, longitude: 100.5018 } as const;
