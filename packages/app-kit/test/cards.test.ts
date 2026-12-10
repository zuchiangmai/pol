import type { HeldRecord } from "@pol/contract/records";
import {
  bodyCid,
  claimCode,
  INVITE_TYPE,
  ROLE_TYPE,
  randomSecretKey,
  recordCid,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  secretKeySigner,
  sha256,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { seatKey } from "../src/kinds/seat.ts";
import { buildCardLink, Cards, type ContactKind, cardsUnit, Names, resolveContact } from "../src/kinds/site.ts";
import { checkUnit } from "../src/projection.ts";
import { record } from "../src/record.ts";
import { s } from "../src/schema.ts";

const CITY = "did:zu:city1";
const ALICE = "did:zu:alice1";
const BOB = "did:zu:bob2";
const OTHER_CITY = "did:zu:othercity";

const SiteIndexes = record(
  "site/index",
  s.object({ kind: s.optional(s.oneOf("garden", "static")), root: s.optional(s.string(16)), off: s.optional(s.boolean()) }),
);

const signers = new Map<string, ReturnType<typeof secretKeySigner>>();
function signerOf(did: string) {
  let got = signers.get(did);
  if (!got) {
    got = secretKeySigner(randomSecretKey());
    signers.set(did, got);
  }
  return got;
}

async function held(
  by: string,
  to: string,
  type: string,
  key: string,
  at: number,
  body: ValueMap | null,
  pending = false,
): Promise<HeldRecord> {
  const bCid = body === null ? null : bodyCid(body);
  const header = await signRecord({ by, to, type, key, at, body: bCid }, signerOf(by));
  return {
    cid: recordCid(header),
    header,
    body: body ?? undefined,
    ...(pending ? { pending: true } : {}),
  };
}

describe("site/card contact normalization and resolution", () => {
  it("normalizes WeChat as copy-only, Email as dual-action, and Telegram/X/WhatsApp as openable URLs", () => {
    const wx = buildCardLink("wechat", "  mochen_cm  ");
    expect(wx).toEqual({ kind: "wechat", label: "微信", value: "mochen_cm", url: "" });
    expect(wx && resolveContact(wx)).toEqual({ mode: "copy", kind: "wechat", label: "微信", value: "mochen_cm" });

    const tg = buildCardLink("telegram", "@mochen");
    expect(tg).toEqual({ kind: "telegram", label: "Telegram", value: "@mochen", url: "https://t.me/mochen" });
    expect(tg && resolveContact(tg)).toEqual({
      mode: "open",
      kind: "telegram",
      label: "Telegram",
      display: "@mochen",
      href: "https://t.me/mochen",
    });

    const mail = buildCardLink("email", "mo@zuzalu.ink");
    expect(mail).toEqual({ kind: "email", label: "邮箱", value: "mo@zuzalu.ink", url: "mailto:mo@zuzalu.ink" });
    expect(mail && resolveContact(mail)).toEqual({
      mode: "email",
      kind: "email",
      label: "邮箱",
      email: "mo@zuzalu.ink",
      href: "mailto:mo@zuzalu.ink",
    });

    const x = buildCardLink("x", "https://x.com/mochen_dev");
    expect(x).toEqual({ kind: "x", label: "X", value: "@mochen_dev", url: "https://x.com/mochen_dev" });

    const wa = buildCardLink("whatsapp", "+66 81 234 5678");
    expect(wa).toEqual({ kind: "whatsapp", label: "WhatsApp", value: "+66 81 234 5678", url: "https://wa.me/66812345678" });
  });

  it("infers legacy URL-only CardLink entries and blocks unsafe URI schemes", () => {
    expect(resolveContact({ label: "TG", url: "https://t.me/alice_zu" })).toEqual({
      mode: "open",
      kind: "telegram",
      label: "TG",
      display: "@alice_zu",
      href: "https://t.me/alice_zu",
    });
    expect(resolveContact({ label: "Evil", url: "javascript:alert(1)" })).toBeUndefined();
    expect(resolveContact({ label: "Data", url: "data:text/html,<h1>x</h1>" })).toBeUndefined();
    expect(resolveContact({ label: "Empty", url: "" })).toBeUndefined();
  });

  it("accepts extended CardLink entries under Cards schema", () => {
    const wx = buildCardLink("wechat", "mochen_cm");
    const tg = buildCardLink("telegram", "mochen");
    expect(wx).toBeDefined();
    expect(tg).toBeDefined();
    expect(
      Cards.fits({
        name: "陈默",
        bio: "分布式系统与线下共居实验",
        links: [wx, tg],
      }),
    ).toBe(true);
  });

  it("property: buildCardLink never emits unsafe schemes and round-trips through Cards schema", () => {
    const kinds: readonly ContactKind[] = [
      "wechat",
      "telegram",
      "whatsapp",
      "x",
      "email",
      "discord",
      "signal",
      "github",
      "website",
      "other",
    ];
    fc.assert(
      fc.property(fc.constantFrom(...kinds), fc.string({ maxLength: 80 }), (kind, input) => {
        const built = buildCardLink(kind, input);
        if (!built) return;
        expect(Cards.fits({ name: "Tester", bio: "", links: [built] })).toBe(true);
        const resolved = resolveContact(built);
        expect(resolved).toBeDefined();
        if (resolved?.mode === "open") {
          expect(/^https?:\/\//i.test(resolved.href)).toBe(true);
        } else if (resolved?.mode === "email") {
          expect(resolved.href.startsWith("mailto:")).toBe(true);
        } else if (resolved?.mode === "copy") {
          expect(resolved.value.trim().length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 150 },
    );
  });
});

describe("cardsUnit pure order-invariant fold", () => {
  it("satisfies checkUnit order-invariance and ignores unrelated records", async () => {
    const unit = cardsUnit(CITY);
    const records: HeldRecord[] = [
      await held(ALICE, CITY, Names.type, "alice", 100, {}),
      await held(ALICE, CITY, Cards.type, "card", 200, {
        name: "阿狸",
        bio: "常驻清迈",
        links: [
          { kind: "wechat", label: "微信", value: "ali_wx", url: "" },
          { kind: "telegram", label: "Telegram", value: "@alice", url: "https://t.me/alice" },
        ],
      }),
      await held(ALICE, CITY, SiteIndexes.type, "site", 300, { kind: "garden", root: "home" }),
      await held(BOB, CITY, Names.type, "bob", 150, {}),
      await held(BOB, CITY, Cards.type, "card", 250, { name: "阿博", bio: "", links: [] }),
      await held(BOB, CITY, SiteIndexes.type, "site", 350, { kind: "garden", root: "home", off: true }),
    ];
    const unrelated: HeldRecord[] = [
      await held(ALICE, OTHER_CITY, Cards.type, "card", 999, { name: "Other", bio: "", links: [] }),
      await held(ALICE, CITY, "ev/join", "some-ev", 500, {}),
    ];

    checkUnit(unit, records, unrelated);

    let state = unit.init();
    for (const r of records) state = unit.apply(state, r);
    const snap = unit.view(state);

    const alice = snap.people.get(ALICE);
    expect(alice?.name).toBe("阿狸");
    expect(alice?.handle).toBe("alice");
    expect(alice?.bio).toBe("常驻清迈");
    expect(alice?.hasGarden).toBe(true);
    expect(alice?.contacts.map((c) => c.mode)).toEqual(["copy", "open"]);

    const bob = snap.people.get(BOB);
    expect(bob?.name).toBe("阿博");
    expect(bob?.handle).toBe("bob");
    expect(bob?.hasGarden).toBe(false);
  });

  it("folds unsettled reserved visa cards and transfers them to the claimer on seat/claim", async () => {
    const unit = cardsUnit(CITY);
    const secret = new Uint8Array(16).fill(9);
    const invite = await held(ALICE, CITY, INVITE_TYPE, seatInviteKey("dr-lin"), 100, {
      hash: sha256(secret),
      seat: seatLock(secret),
      until: 50_000,
    });
    const seatCid = invite.cid.toString();
    const standIn = seatDid(seatCid);
    const records: HeldRecord[] = [
      await held(CITY, CITY, ROLE_TYPE, "r0", 50, { who: ALICE, kind: "resident", ok: true }),
      await held(CITY, CITY, ROLE_TYPE, "r1", 60, { who: ALICE, kind: "coordinator", ok: true }),
      invite,
      await held(ALICE, CITY, Cards.type, seatKey(seatCid, "card"), 120, { name: "Dr. Lin", bio: "Guest speaker", links: [] }),
      await held(ALICE, CITY, SiteIndexes.type, seatKey(seatCid, "site"), 130, { kind: "garden", root: "home" }),
    ];
    let state = unit.init();
    for (const r of records) state = unit.apply(state, r);
    const openSnap = unit.view(state);
    expect(openSnap.handles.get(standIn)).toBe("dr-lin");
    expect(openSnap.people.get(standIn)).toMatchObject({ name: "Dr. Lin", handle: "dr-lin", hasGarden: true });

    const claim = await held(BOB, CITY, SEAT_CLAIM_TYPE, seatCid, 200, { code: claimCode(secret) });
    checkUnit(unit, [...records, claim], []);
    state = unit.apply(state, claim);
    const settledSnap = unit.view(state);
    expect(settledSnap.people.has(standIn)).toBe(false);
    expect(settledSnap.handles.get(BOB)).toBe("dr-lin");
    expect(settledSnap.people.get(BOB)).toMatchObject({ name: "Dr. Lin", handle: "dr-lin", hasGarden: true });
  });
});
