// The pure half of the upgrade, on a small made-up V0.2 city: collecting and
// verifying what V0.2 kept, what stays out of the archive, the three record
// types, and the converters, whose bodies are checked against V0.3's own
// schemas.

import { Events, Joins, Materials, Names, Reviews, Seen } from "@pol/app-kit";
import { bodyCid, Cid, type Header, randomSecretKey, secretKeySigner, sha256, signRecord, toHex, type ValueMap } from "@pol/zu";
import { Comments } from "@pol-market/archive/records";
import { Notices } from "@pol-market/bulletin/records";
import { Places } from "@pol-market/curate/records";
import { Cards, Indexes, Pages } from "@pol-market/garden/records";
import { beforeAll, describe, expect, test } from "vitest";
import { type Conversion, convert } from "../src/convert.ts";
import { type Corpus, collect, type Line, withheld } from "../src/corpus.ts";
import {
  ARCHIVE_TYPE,
  archiveBody,
  blobCidOf,
  didLogs,
  FROM_TYPE,
  filesIn,
  fromBody,
  keyCheckOf,
  parseRoster,
  readArchive,
  readFrom,
  successorStatement,
} from "../src/records.ts";
import { type OldCity, oldCity } from "./city.ts";
import { Episodes, Shows } from "./pod.ts";

const CITY_DID = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const didOf = (role: string): string =>
  `did:zu:${role
    .padEnd(24, "a")
    .slice(0, 24)
    .replace(/[^a-z2-7]/g, "a")}`;

let old: OldCity;
let corpus: Corpus;

/** A block's text runs, joined. */
const plain = (block: ValueMap | undefined): string =>
  ((block?.content as { text: string }[] | undefined) ?? []).map((r) => r.text).join("");

const lines = (city: OldCity): Line[] => [...city.tags].flatMap(([tag, list]) => list.map((raw) => ({ tag, raw })));

beforeAll(async () => {
  old = await oldCity();
  corpus = collect(lines(old));
});

describe("what V0.2 kept", () => {
  test("each record once, with every tag it was under; a forged line refused", () => {
    expect(corpus.refused.map((r) => r.verdict)).toEqual(["signature"]);
    const found = corpus.records.get(old.city);
    expect(found?.tags).toEqual([`ev:${old.ids.event?.slice(0, 16)}`, `polis:${old.city.slice(0, 16)}`].sort());
    expect(collect(lines(old)).records).toEqual(corpus.records);
  });

  test("what V0.2 did not give to everyone stays out, and says why", () => {
    const out = withheld(corpus);
    expect(out.get(old.ids.sealed as string)).toBe("self");
    expect(out.get(old.ids.held as string)).toBe("held");
    expect(out.get(old.ids["item-private"] as string)).toBe("private");
    expect(out.get(old.ids["item-dropped"] as string)).toBe("dropped");
    expect(out.has(old.ids["item-link"] as string)).toBe(false);
    expect(out.has(old.ids.comment as string)).toBe(false);
  });
});

describe("the archive entry", () => {
  test("holds the original bytes and the files its body names; reads back as the record its key names", async () => {
    const image = corpus.records.get(old.ids["item-image"] as string);
    if (!image) throw new Error("no image");
    const files = filesIn(image.rec.e.body, (h) => old.files.get(h)?.length);
    expect(files).toHaveLength(1);
    expect(files[0]?.mime).toBe("image/png");
    const body = archiveBody(image, files);
    expect(body.check).toBe("inception");
    expect((body.files as ValueMap[])[0]?.ref).toEqual(blobCidOf(files[0]?.hash as string));
    const city = secretKeySigner(randomSecretKey());
    const header = await signRecord(
      { by: CITY_DID, to: CITY_DID, type: ARCHIVE_TYPE, key: image.id, at: 1, body: bodyCid(body) },
      { pub: city.pub, sign: city.sign },
    );
    const got = readArchive(header, body);
    if (typeof got === "string") throw new Error(got);
    expect(got.record.raw).toBe(image.raw);
    expect(readArchive({ ...header, key: old.city } as Header, body)).toMatch(/not the record/);
    expect(readArchive(header, { ...body, raw: new TextEncoder().encode(image.raw.replace("一张图", "两张图")) })).toMatch(/verify/);
  });

  test("a long original goes to a blob, and reads back from it", async () => {
    const notice = corpus.records.get(old.ids["notice-1"] as string);
    if (!notice) throw new Error("no notice");
    const raw = new TextEncoder().encode(notice.raw);
    const file = { hash: toHex(sha256(raw)), size: raw.length, mime: "application/json" };
    const body = archiveBody(notice, [], file);
    expect(body.raw).toBeUndefined();
    const city = secretKeySigner(randomSecretKey());
    const header = await signRecord({ by: CITY_DID, to: CITY_DID, type: ARCHIVE_TYPE, key: notice.id, at: 1, body: bodyCid(body) }, city);
    expect(readArchive(header, body)).toMatch(/not here/);
    const got = readArchive(header, body, (cid) => (cid.equals(blobCidOf(file.hash)) ? raw : undefined));
    expect(typeof got === "string" ? got : got.record.id).toBe(notice.id);
  });

  test("a blob CID is the V0.2 file name", () => {
    const [hash, bytes] = [...old.files][0] as [string, Uint8Array];
    expect(blobCidOf(hash).toString()).toBe(Cid.of(0x55, bytes).toString());
  });
});

describe("the roster", () => {
  test("is read in one shape only", () => {
    const r = parseRoster(old.roster);
    expect(r.members.map((m) => m.id)).toEqual([old.people.founder.id, old.people.curator.id, old.people.resident.id].sort());
    expect(() => parseRoster({ ...(old.roster as object), members: [{ id: "x", roles: [] }] })).toThrow(/identity number/);
    expect(() => parseRoster({ ...(old.roster as object), members: [{ id: old.city, roles: ["mayor"] }] })).toThrow(/roles/);
  });
});

describe("the two-way link", () => {
  test("holds when the old key names the new DID and the new DID signs it", async () => {
    const { resident } = old.people;
    const did = didOf("resident");
    const statement = await successorStatement(resident.signer, resident.id, did, 1_800_000_000_000);
    const body = fromBody(resident.id, statement);
    const header = { type: FROM_TYPE, by: did, key: resident.id } as Header;
    expect(readFrom(header, body)).toEqual({ ok: true, id: resident.id, did, check: "inception" });
    expect(readFrom({ ...header, by: didOf("visitor") } as Header, body)).toMatchObject({ ok: false });
    expect(readFrom({ ...header, key: old.people.visitor.id } as Header, body)).toMatchObject({ ok: false });
  });

  test("a version 2 keyring's signing key holds only when the key check finds it in the identity's did:webvh", async () => {
    const { resident } = old.people;
    const device = secretKeySigner(randomSecretKey());
    const did = didOf("resident");
    const body = fromBody(resident.id, await successorStatement(device, resident.id, did, 1));
    const header = { type: FROM_TYPE, by: did, key: resident.id } as Header;
    // No evidence at all: no did:webvh log for this identity.
    expect(readFrom(header, body)).toMatchObject({ ok: false, code: "no-did-log" });
    // V0.2 having taken records signed with the key is no longer enough: the city kept none of its logs here.
    expect(readFrom(header, body, keyCheckOf(didLogs(corpus)))).toMatchObject({ ok: false, code: "no-did-log" });
    expect(
      readFrom(header, body, (id, key) =>
        id === resident.id && key === `did:key:${device.pub}` ? { ok: true, check: "did" } : { ok: false, code: "key-not-current" },
      ),
    ).toMatchObject({ ok: true, check: "did" });
  });
});

describe("the converters", () => {
  const plan = (upgraded: string[]) => {
    const dids = new Map(upgraded.map((role) => [old.people[role as keyof OldCity["people"]].id, didOf(role)]));
    return convert(corpus, {
      city: old.city,
      cityDid: CITY_DID,
      successor: (id) => dids.get(id),
      withheld: withheld(corpus),
      members: new Set(parseRoster(old.roster).members.map((m) => m.id)),
    });
  };
  const of = (list: readonly Conversion[], type: string): Conversion[] => list.filter((c) => c.type === type);

  test("each body fits V0.3's type, written to the city, keyed by the V0.2 id", () => {
    const { done } = plan(["founder", "curator", "resident", "visitor"]);
    const schemas: Record<string, { readonly parse: (held: never) => unknown }> = {
      "notice/post": Notices,
      "ev/event": Events,
      "ev/join": Joins,
      "ev/seen": Seen,
      "ev/review": Reviews,
      "ev/places": Places,
      "arc/item": Materials,
      "arc/comment": Comments,
      "site/card": Cards,
      "site/page": Pages,
      "site/index": Indexes,
      "garden/name": Names,
      "pod/show": Shows,
      "pod/episode": Episodes,
    };
    expect(new Set(done.map((c) => c.type))).toEqual(new Set(Object.keys(schemas)));
    for (const c of done) {
      expect(c.to).toBe(CITY_DID);
      const parsed = (schemas[c.type] as unknown as { parse: (held: unknown) => unknown }).parse({
        header: { type: c.type, by: "x", key: c.key, at: 1 },
        body: c.body,
        cid: { toString: () => "b" },
      });
      expect(parsed, `${c.type} ${JSON.stringify(c.body)}`).toBeDefined();
      expect(JSON.stringify(c.body)).not.toMatch(/\d\.\d/); // no floats
    }
  });

  test("notices: a notice taken down stays down; the text is trimmed", () => {
    const notices = of(plan(["founder"]).done, "notice/post");
    expect(notices.map((n) => n.body.text)).toEqual(["第一条告示"]);
    expect(notices[0]?.key).toBe(`v02-${old.ids["notice-1"]}`);
    expect((notices[0]?.body.v02 as ValueMap | undefined)?.id).toBe(old.ids["notice-1"]);
  });

  test("events: the author's edits count, another's do not; no end is three hours; cuts are said", () => {
    const all = of(plan(["curator"]).done, "ev/event");
    const event = all.find((e) => e.body.scope === undefined);
    if (!event) throw new Error("no event");
    // The link-only event comes over too, saying who V0.2 showed it to (zumind 0166).
    expect(all.filter((e) => e !== event).map((e) => e.body.scope)).toEqual(["link"]);
    expect(event.body.place).toBe("花园");
    expect((event.body.title as string).length).toBe(80);
    expect((event.body.end as number) - (event.body.start as number)).toBe(3 * 3_600_000);
    expect((event.body.v02 as ValueMap).cut).toEqual(["end", "title"]);
  });

  test("joins, check-ins and reviews wait for the event's host to upgrade", () => {
    const before = plan(["resident", "founder"]);
    expect(of(before.done, "ev/join")).toEqual([]);
    expect(before.waiting.map((w) => [w.type, w.needs])).toEqual(
      expect.arrayContaining([
        ["ev/join", [old.people.curator.id]],
        ["ev/review", [old.people.curator.id]],
      ]),
    );
    const after = plan(["resident", "founder", "curator"]);
    const ref = `${didOf("curator")}~v02-${old.ids.event}`;
    expect(of(after.done, "ev/join").map((j) => [j.author, j.key])).toEqual([[old.people.resident.id, ref]]);
    expect(of(after.done, "ev/review").map((r) => r.key)).toEqual([ref]);
    expect(of(after.done, "ev/seen").map((s) => s.body.who)).toEqual([didOf("resident")]);
  });

  test("the archive: only public links and notes in this city; a comment names the item's new ref", () => {
    const { done } = plan(["resident", "founder"]);
    expect(of(done, "arc/item").map((i) => i.body.title)).toEqual(["一个链接"]);
    expect(of(done, "arc/comment")[0]?.body.item).toBe(`${didOf("resident")}~v02-${old.ids["item-link"]}`);
  });

  test("a card: the profile's name and bio, the links of the V0.2 card, its avatar, direction and blocks", () => {
    const [card] = of(plan(["curator"]).done, "site/card");
    if (!card) throw new Error("no card");
    expect(card.body).toMatchObject({
      name: "策展人",
      bio: "管活动",
      links: [{ label: "主页", url: "https://example.org/me" }],
      direction: "做活动",
      blocks: [
        { type: "text", title: "最近在做", text: "测试" },
        { type: "links", title: "主页", links: [{ title: "主页", url: "https://example.org/me" }] },
      ],
    });
    const avatar = (card.body.avatar as { file: ValueMap }).file;
    const face = [...old.sites].find(([, f]) => new TextDecoder().decode(f.bytes) === "the curator's face")?.[0] as string;
    expect(avatar.hash).toBe(blobCidOf(face).toString());
    expect((avatar.blob as ValueMap).ref).toEqual(blobCidOf(face));
    expect((card.body.v02 as ValueMap).cut).toBeUndefined();
  });

  test("names: first come first served, one a person, a name given back is gone", () => {
    const { done } = plan(["founder", "curator", "resident"]);
    expect(of(done, "garden/name").map((n) => [n.author, n.key])).toEqual(
      expect.arrayContaining([
        [old.people.curator.id, "curator"],
        [old.people.resident.id, "resident"],
      ]),
    );
    expect(of(done, "garden/name")).toHaveLength(2);
    expect(withheld(corpus).has(old.ids["handle-curator"] as string)).toBe(false);
  });

  test("a garden: the version shown, each page with its blocks, an index naming them, pictures by CID", () => {
    const done = plan(["curator"]).done.filter((c) => c.author === old.people.curator.id);
    const pages = of(done, "site/page");
    expect(pages.map((p) => [p.key, p.body.title, p.body.order, p.body.home])).toEqual([
      ["home1", "策展人", 0, true],
      ["about1", "关于", 1, undefined],
    ]);
    const home = pages[0]?.body.blocks as ValueMap[];
    expect(plain(home[0])).toBe("你好"); // the second version, not the first
    const photo = [...old.sites].find(([, f]) => new TextDecoder().decode(f.bytes).startsWith("a picture"))?.[0] as string;
    const cid = blobCidOf(photo).toString();
    expect(home[1]?.props).toMatchObject({ media: cid, w: 640 });
    expect(pages[0]?.body.text).toBe("# 你好\n\n\n\n关于");
    const [index] = of(done, "site/index");
    if (!index) throw new Error("no index");
    expect(index.body).toMatchObject({ kind: "garden", root: "home1", pages: ["home1", "about1"], style: { theme: "polis" } });
    const listed = (index.body.files as Record<string, ValueMap>)[`/media/${cid}`];
    expect(listed).toMatchObject({ hash: cid, mime: "image/png", blob: { ref: blobCidOf(photo) } });
    expect(index.body.v02).toMatchObject({ id: old.ids["tree-2"] });
  });

  test("a podcast: the show at its plot's key, each episode naming it by ref, the audio by CID", () => {
    const done = plan(["curator"]).done.filter((c) => c.author === old.people.curator.id);
    const [show] = of(done, "pod/show");
    expect(show?.key).toBe("podcast");
    expect(show?.body).toMatchObject({ title: "城里的声音", about: "一档播客", author: "策展人", lang: "zh", guid: "g-1" });
    expect((show?.body.cover as ValueMap | undefined)?.path).toBe("/cover.png");
    const [episode] = of(done, "pod/episode");
    expect(episode?.key).toBe("v02-ep-1");
    expect(episode?.body).toMatchObject({ show: `${didOf("curator")}~podcast`, title: "第一集", about: "开场", n: 1, dur: 2 });
    const file = episode?.body.file as ValueMap;
    expect(file).toMatchObject({ path: "/e/ep-1.m4a", mime: "audio/mp4", cid: blobCidOf(file.hash as string).toString() });
    // The podcast plot is not the person's site.
    expect(of(done, "site/index")).toHaveLength(1);
  });

  test("an uploaded site: its files by path; a site taken down is not carried", () => {
    const { done } = plan(["resident", "founder"]);
    expect(of(done, "site/index").filter((c) => c.author === old.people.founder.id)).toEqual([]);
    const [index, ...rest] = of(done, "site/index").filter((c) => c.author === old.people.resident.id);
    expect(rest).toEqual([]);
    expect(index?.body.kind).toBe("static");
    expect(Object.keys(index?.body.files as ValueMap).sort()).toEqual(["/index.html", "/style.css"]);
    expect(of(done, "site/page").filter((c) => c.author !== old.people.curator.id)).toEqual([]);
  });

  test("one person's plan is the part of everyone's that is theirs", () => {
    const all = plan(["founder", "curator", "resident"]);
    const mine = convert(
      corpus,
      {
        city: old.city,
        cityDid: CITY_DID,
        successor: (id) => (id === old.people.curator.id ? didOf("curator") : undefined),
        withheld: withheld(corpus),
      },
      old.people.resident.id,
    );
    expect(mine.done.every((c) => c.author === old.people.resident.id)).toBe(true);
    expect(of(mine.done, "ev/join")).toEqual(of(all.done, "ev/join"));
  });
});
