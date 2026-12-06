export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
export const BOB = "did:zu:bobbobbobbobbobbobbobbob";
export const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

export const AT = Date.UTC(2026, 10, 18, 4);

export const NAMES: Readonly<Record<string, string>> = { [ME]: "阿丽", [CITY]: "测试城" };
export const nameOf = (did: string): string => NAMES[did] ?? (did.length > 10 ? `…${did.slice(-6)}` : did);

export const cid = (n: number): string => `bafyreid${"a".repeat(40)}${String.fromCharCode(97 + n).repeat(8)}`;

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

export const SIGNERS: Readonly<Record<string, { readonly title: string; readonly name?: string }>> = {
  "memo/note": { title: "备忘录" },
  "bb/pin": { title: "布告栏", name: "bulletin" },
};

export const STATS = { authors: 3, mine: 5, pending: 1, refused: 1 } as const;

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

export const CHECKED = { passed: 6, failed: [{ id: cid(3), type: "notice/post", why: "签名对不上。" }], unchecked: 1 } as const;

export const IMPORTED = {
  kept: 1,
  held: 2,
  refused: [
    { index: 0, id: "", why: "这一项不是一条记录。" },
    { index: 3, id: cid(8), why: "正文和它的指纹对不上。" },
  ],
} as const;

export const FILE = JSON.stringify({ format: "pol/records", v: 1, by: ME, at: new Date(AT).toISOString(), records: [] }, null, 1);
