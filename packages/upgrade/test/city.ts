// A small V0.2 city, made up for the tests, written as V0.2 kept it: one
// KEEP/<tag>.jsonl per tag (the tag percent-encoded, one record per line,
// server/state.py `save`) and KEEP/files/<sha-256>. No real people: roles
// stand for them, keys are fresh.
//
//   founder    coordinator; posts two notices and takes one down; reviews
//   curator    curator; hosts an event, edits it, checks the resident in; a profile and a card
//   resident   joins the event, adds a link and a private note, comments
//   visitor    not a member; joins and then leaves the event
//
// It also holds what must stay out: a sealed record on a me: tag, a held
// score, a dropped item, a record whose signature does not verify.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomSecretKey, type Signer, secretKeySigner, sha256, toHex, utf8 } from "@pol/zu";
import { type Entry, fingerprint, identityOf, type Rec, signV2, signV3 } from "../src/v02.ts";

export interface OldPerson {
  readonly role: string;
  /** The key V0.2 signed with: the inception key here, as in a keyring of version 1. */
  readonly signer: Signer;
  /** The key's seed, as a keyring of version 1 keeps it (the recovery secret S). */
  readonly seed: Uint8Array;
  readonly id: string;
}

export interface OldCity {
  readonly city: string;
  readonly people: Record<"founder" | "curator" | "resident" | "visitor", OldPerson>;
  /** Tag → the records kept under it, as the lines V0.2 wrote. */
  readonly tags: Map<string, string[]>;
  readonly ids: Record<string, string>;
  /** sha-256 hex → the file's bytes. */
  readonly files: Map<string, Uint8Array>;
  /** The files of people's sites and cards, as V0.2 kept them under KEEP/sites/<id16>/<sha-256>. */
  readonly sites: Map<string, { readonly owner: string; readonly bytes: Uint8Array }>;
  readonly roster: unknown;
}

const T0 = 1_760_000_000_000;

function person(role: string): OldPerson {
  const seed = randomSecretKey();
  const signer = secretKeySigner(seed);
  return { role, signer, seed, id: identityOf(`did:key:${signer.pub}`) };
}

export async function oldCity(): Promise<OldCity> {
  const people = {
    founder: person("founder"),
    curator: person("curator"),
    resident: person("resident"),
    visitor: person("visitor"),
  };
  const tags = new Map<string, string[]>();
  const ids: Record<string, string> = {};
  const files = new Map<string, Uint8Array>();
  const sites = new Map<string, { owner: string; bytes: Uint8Array }>();
  const keep = (tag: string, rec: Rec): void => {
    // As server/state.py writes a line: json.dumps(ensure_ascii=False, separators=(",", ":")).
    tags.set(tag, [...(tags.get(tag) ?? []), JSON.stringify(rec)]);
  };
  let clock = T0;
  const sign = async (who: OldPerson, type: string, body: unknown, links: string[] = [], v = 3): Promise<{ id: string; rec: Rec }> => {
    clock += 60_000;
    const entry: Entry = { v, type, by: who.id, key: `did:key:${who.signer.pub}`, deps: [], links, body, at: clock };
    const rec = v === 3 ? await signV3(who.signer, entry) : await signV2(who.signer, entry);
    return { id: fingerprint(entry), rec };
  };
  const inception = async (who: OldPerson): Promise<Rec> =>
    signV2(who.signer, { v: 2, type: "id/inception", by: null, key: `did:key:${who.signer.pub}`, deps: [], links: [], body: {}, at: 0 });

  const found = await sign(people.founder, "polis/found", { name: "试验城", about: "" }, [], 2);
  const city = found.id;
  const pt = `polis:${city.slice(0, 16)}`;
  for (const p of Object.values(people)) keep(pt, await inception(p));
  keep(pt, found.rec);
  const put = async (tag: string, name: string, who: OldPerson, type: string, body: unknown, links: string[] = [], v = 3) => {
    const s = await sign(who, type, body, links, v);
    ids[name] = s.id;
    keep(tag, s.rec);
    return s.id;
  };
  await put(pt, "rename", people.founder, "polis/edit", { name: "试验城·新", about: "一座做测试的城" }, [city]);
  for (const p of [people.curator, people.resident]) {
    const join = await put(pt, `join-${p.role}`, p, "polis/join", {}, [city]);
    await put(pt, `admit-${p.role}`, people.founder, "polis/admit", {}, [city, join, p.id]);
  }
  await put(pt, "notice-1", people.founder, "notice/post", { text: "  第一条告示  " }, [city]);
  const gone = await put(pt, "notice-2", people.founder, "notice/post", { text: "撤回的告示" }, [city]);
  await put(pt, "notice-off", people.founder, "notice/off", {}, [city, gone]);
  await put(pt, "places", people.curator, "polis/places", { list: ["大厅", " 花园 ", "大厅"] }, [city]);

  // An event, on its own tag; a long title is cut to V0.3's 80.
  const ev = await sign(people.curator, "ev/event", {
    polis: city,
    title: `一场活动${"长".repeat(100)}`,
    about: "说明",
    place: "大厅",
    start: T0 + 86_400_000,
    end: null,
    tz: "UTC",
  });
  ids.event = ev.id;
  const et = `ev:${ev.id.slice(0, 16)}`;
  keep(et, ev.rec);
  await put(et, "event-edit", people.curator, "ev/edit", { place: "花园" }, [ev.id]);
  await put(et, "event-edit-other", people.founder, "ev/edit", { place: "别人改的" }, [ev.id]);
  await put(et, "join-resident", people.resident, "ev/join", {}, [ev.id]);
  await put(et, "join-visitor", people.visitor, "ev/join", {}, [ev.id]);
  await put(et, "leave-visitor", people.visitor, "ev/leave", {}, [ev.id]);
  await put(et, "check", people.curator, "ev/check", {}, [ev.id, people.resident.id]);
  await put(pt, "review", people.founder, "polis/review", { ok: true }, [city, ev.id]);
  const linkOnly = await sign(people.resident, "ev/event", { polis: city, title: "凭链接的活动", scope: "link", start: T0 });
  ids["event-link"] = linkOnly.id;
  keep(`ev:${linkOnly.id.slice(0, 16)}`, linkOnly.rec);

  // The archive: a link, a private note, a dropped note, a hidden-by-hold score; a comment; a file.
  const pic = utf8("not really a picture");
  const hash = toHex(sha256(pic));
  files.set(hash, pic);
  await put(pt, "item-link", people.resident, "arc/block", { kind: "link", title: "一个链接", url: "https://example.org/a" });
  await put(pt, "item-private", people.resident, "arc/block", { kind: "text", title: "私密", body: "只给自己", private: true });
  const dropped = await put(pt, "item-dropped", people.curator, "arc/block", { kind: "text", title: "删掉的", body: "删掉的" });
  await put(pt, "item-drop", people.curator, "arc/mark", { to: "drop" }, [dropped]);
  await put(pt, "item-image", people.curator, "arc/block", { kind: "image", title: "一张图", file: hash, mime: "image/png" });
  await put(pt, "comment", people.founder, "arc/comment", { text: "好链接" }, [ids["item-link"] as string]);
  await put(et, "held", people.curator, "hack/score", { scores: [3], hold: { key: "k", to: [], open: [] } }, [ev.id]);

  // A person's own: their profile and card (site tag), and what was sealed for them alone.
  const st = `site:${people.curator.id.slice(0, 16)}`;
  await put(pt, "profile", people.curator, "id/profile", { name: "策展人", bio: "管活动" });
  await put(st, "card", people.curator, "site/card", {
    v: 1,
    blocks: [
      { type: "text", title: "最近在做", text: "测试" },
      { type: "links", title: "主页", links: [{ title: "主页", url: "https://example.org/me" }] },
    ],
  });
  // Names, on each person's me: tag: the resident asks for the curator's and is not given it; the founder gives one back.
  await put(`me:${people.curator.id.slice(0, 16)}`, "handle-curator", people.curator, "id/handle", { name: "curator" });
  await put(`me:${people.resident.id.slice(0, 16)}`, "handle-taken", people.resident, "id/handle", { name: "curator" });
  await put(`me:${people.resident.id.slice(0, 16)}`, "handle-resident", people.resident, "id/handle", { name: "resident" });
  await put(`me:${people.founder.id.slice(0, 16)}`, "handle-founder", people.founder, "id/handle", { name: "founder" });
  await put(`me:${people.founder.id.slice(0, 16)}`, "handle-gone", people.founder, "id/handle", { name: "" });

  // Sites. The curator's garden, published twice (the second replaces the first), with a picture and an avatar of
  // their own; the resident's uploaded site; the founder's site, taken down.
  const keepSite = (owner: OldPerson, text: string): { hash: string; size: number } => {
    const bytes = utf8(text);
    const h = toHex(sha256(bytes));
    sites.set(h, { owner: owner.id, bytes });
    return { hash: h, size: bytes.length };
  };
  const photo = keepSite(people.curator, "a picture on the curator's page");
  const face = keepSite(people.curator, "the curator's face");
  const garden = (title: string) => ({
    plot: "",
    kind: "garden",
    files: { [`/media/${photo.hash}`]: { hash: photo.hash, mime: "image/png", size: photo.size } },
    site: {
      root: "home1",
      pages: [
        {
          id: "home1",
          title: "",
          blocks: [
            { id: "b1", type: "heading", props: { level: 1 }, content: [{ text: title }] },
            { id: "b2", type: "image", props: { media: photo.hash, w: 640.4, h: 320 } },
            { id: "b3", type: "pageLink", props: { pageId: "about1" } },
          ],
        },
        { id: "about1", title: "关于", blocks: [{ id: "c1", type: "paragraph", content: [{ text: "一段话" }] }] },
      ],
      style: { theme: "polis" },
    },
  });
  const first = await put(st, "tree-1", people.curator, "site/tree", garden("旧的"));
  await put(st, "tree-2", people.curator, "site/tree", garden("你好"), [first]);
  const index = keepSite(people.resident, "<!doctype html><title>mine</title>");
  const style = keepSite(people.resident, "body { color: red }");
  await put(`site:${people.resident.id.slice(0, 16)}`, "tree-static", people.resident, "site/tree", {
    plot: "",
    kind: "static",
    files: {
      "/index.html": { hash: index.hash, mime: "text/html", size: index.size },
      "/style.css": { hash: style.hash, mime: "text/css", size: style.size },
    },
  });
  const cover = keepSite(people.curator, "the show's cover");
  const voice = keepSite(people.curator, "an episode's audio");
  await put(st, "tree-podcast", people.curator, "site/tree", {
    plot: "podcast",
    kind: "podcast",
    files: {
      "/cover.png": { hash: cover.hash, mime: "image/png", size: cover.size },
      "/e/ep-1.m4a": { hash: voice.hash, mime: "audio/mp4", size: voice.size },
    },
    show: { cover: "/cover.png", title: "城里的声音", about: "一档播客", author: "策展人", lang: "zh", explicit: false, guid: "g-1" },
    episodes: [{ guid: "ep-1", title: "第一集", notes: "开场", at: T0 + 5, n: 1, season: 1, file: "/e/ep-1.m4a", dur: 2.4 }],
  });
  await put(`site:${people.founder.id.slice(0, 16)}`, "tree-off", people.founder, "site/tree", { plot: "", off: true });
  await put(st, "card-2", people.curator, "site/card", {
    v: 1,
    avatar: { file: { hash: face.hash, mime: "image/webp", size: face.size } },
    direction: "做活动",
    blocks: [
      { type: "text", title: "最近在做", text: "测试" },
      { type: "links", title: "主页", links: [{ title: "主页", url: "https://example.org/me" }] },
    ],
  });
  await put(`me:${people.resident.id.slice(0, 16)}`, "sealed", people.resident, "link/know", {}, [people.curator.id]);

  // A line whose signature does not verify: refused, not archived.
  const bad = await sign(people.visitor, "notice/post", { text: "x" }, [city]);
  keep(pt, { ...bad.rec, e: { ...bad.rec.e, body: { text: "改过" } } });
  // The same record kept under a second tag.
  keep(et, JSON.parse((tags.get(pt) as string[])[4] as string) as Rec);

  const roster = {
    type: "sibian-os/roster",
    v: 1,
    city,
    at: clock + 1,
    members: [
      { id: people.founder.id, roles: ["coordinator"] },
      { id: people.curator.id, roles: ["curator"] },
      { id: people.resident.id, roles: [] },
    ],
  };
  return { city, people, tags, ids, files, sites, roster };
}

/** Writes the city as V0.2's KEEP folder; also a secret file the upgrade must not open. */
export function writeKeep(dir: string, city: OldCity): void {
  mkdirSync(join(dir, "files"), { recursive: true });
  for (const [tag, lines] of city.tags) writeFileSync(join(dir, `${encodeURIComponent(tag)}.jsonl`), lines.map((l) => `${l}\n`).join(""));
  for (const [hash, bytes] of city.files) writeFileSync(join(dir, "files", hash), bytes);
  for (const [hash, { owner, bytes }] of city.sites) {
    mkdirSync(join(dir, "sites", owner.slice(0, 16)), { recursive: true });
    writeFileSync(join(dir, "sites", owner.slice(0, 16), hash), bytes);
  }
  writeFileSync(join(dir, "deepseek.key"), "not a real key\n");
}
