export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
export const BOB = "did:zu:q4cm5j2xk7hvn3oaz6t2wbob";
export const CAT = "did:zu:q4cm5j2xk7hvn3oaz6t2wcat";
export const DAN = "did:zu:q4cm5j2xk7hvn3oaz6t2wdan";

export const NAMES: Readonly<Record<string, string>> = { [BOB]: "鲍勃" };

export const short = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);

export const nameOf = (did: string, card?: string): string => NAMES[did] ?? (card || short(did));

export const BOB_AT = "bb".repeat(32);
export const CAT_AT = "cc".repeat(32);

export const PEERS = [
  { who: BOB, name: "Bob", endpoint: BOB_AT, how: "geo" },
  { who: CAT, name: "Cat", endpoint: CAT_AT },
] as const;

export const AT = Date.UTC(2026, 10, 18, 4);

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

export const PICTURE = { who: CAT, name: "Cat", file: "猫.png", type: "image/png", bytes: [137, 80, 78, 71], via: "direct" } as const;
export const PICTURE_URL = "blob:https://pol.invalid/picture";

export const SPOT = { latitude: 13.7563, longitude: 100.5018 } as const;
