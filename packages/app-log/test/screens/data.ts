// The one set of made-up data 日志's screens are drawn with: each screen's
// HTML is kept in this folder. Times are UTC; the tests that draw these run
// with TZ=UTC and the source words (zh-Hans).

/** The person on this device. */
export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
export const BOB = "did:zu:bobbobbobbobbobbobbobbob";
export const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

export const AT = Date.UTC(2026, 10, 18, 4);

/** Names the device knows; anyone else is called by the end of their DID. */
export const NAMES: Readonly<Record<string, string>> = { [ME]: "阿丽", [CITY]: "测试城" };
export const nameOf = (did: string): string => NAMES[did] ?? (did.length > 10 ? `…${did.slice(-6)}` : did);

/** A CID in its string form: all begin alike, and the last eight letters tell them apart. */
export const cid = (n: number): string => `bafyreid${"a".repeat(40)}${String.fromCharCode(97 + n).repeat(8)}`;

/** One record as the list holds it (the shape of 日志's LogRecord). */
export interface Rec {
  readonly id: string;
  readonly type: string;
  readonly key: string;
  readonly by: string;
  readonly to: string | undefined;
  readonly at: number;
  readonly prev: readonly string[];
  readonly removal: boolean;
  readonly pending: boolean;
  readonly refused: string | undefined;
}

const rec = (n: number, type: string, by: string, over: Partial<Rec> = {}): Rec => ({
  id: cid(n),
  type,
  key: `k${n}`,
  by,
  to: CITY,
  at: AT + n * 60_000,
  prev: [],
  removal: false,
  pending: false,
  refused: undefined,
  ...over,
});

/**
 * Every record held, oldest first: a profile with no time (身份创建); a note and its removal, not sent yet; a
 * notice of Bob's and one of the person's the host refused; an event the city keeps from V0.2 (zumind 0165); a
 * resident's app's record and one of an app pol publishes, each named by the app here that signs it.
 */
export const RECORDS: readonly Rec[] = [
  rec(0, "id/profile", ME, { at: 0, to: undefined }),
  rec(1, "note/text", ME),
  rec(2, "note/text", ME, { prev: [cid(1)], removal: true, pending: true }),
  rec(3, "notice/post", BOB, { to: undefined }),
  rec(4, "notice/post", ME, { refused: "deny" }),
  rec(5, "ev/event", CITY),
  rec(6, "memo/note", BOB, { prev: [cid(9)] }),
  rec(7, "bb/pin", ME),
];

/** The app here that signs a kind no word covers (日志's LogSigner). */
export const SIGNERS: Readonly<Record<string, { readonly title: string; readonly name?: string }>> = {
  "memo/note": { title: "备忘录" },
  "bb/pin": { title: "布告栏", name: "bulletin" },
};

export const STATS = { authors: 3, mine: 5, pending: 1, refused: 1 } as const;

/** A record as data a person can read (日志's json): its header and its body. */
export function jsonOf(id: string): unknown {
  const r = RECORDS.find((x) => x.id === id);
  if (!r) return undefined;
  return {
    cid: id,
    header: {
      v: 1,
      by: r.by,
      ...(r.to === undefined ? {} : { to: r.to }),
      type: r.type,
      key: r.key,
      at: r.at,
      prev: r.prev,
      body: r.removal ? null : `bafyreib${"c".repeat(51)}`,
      pub: "a".repeat(64),
    },
    body: r.removal ? null : { text: "你好", n: 3, ok: true },
  };
}

/** What checking again found: one record whose signature does not check, one whose signer's keys cannot be read now. */
export const CHECKED = { passed: 6, failed: [{ id: cid(3), type: "notice/post", why: "签名对不上。" }], unchecked: 1 } as const;

/** What reading a file found: one kept, two here already, two refused (one not a record at all). */
export const IMPORTED = {
  kept: 1,
  held: 2,
  refused: [
    { index: 0, id: "", why: "这一项不是一条记录。" },
    { index: 3, id: cid(8), why: "正文和它的指纹对不上。" },
  ],
} as const;

/** The file 导出全部 writes, as a page in a frame shows it to copy. */
export const FILE = JSON.stringify({ format: "pol/records", v: 1, by: ME, at: new Date(AT).toISOString(), records: [] }, null, 1);
