import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { afterAll, expect, test } from "vitest";
import { type Conversion, convert } from "../src/convert.ts";
import { collect, type Line } from "../src/corpus.ts";
import { shownPrepared } from "../src/prepared.ts";
import { readPrepared } from "../src/prepared-folder.ts";
import { type Entry, identityOf, signV3 } from "../src/v02.ts";

const CITY = "a".repeat(64);
const CITY_DID = "did:zu:cccccccccccccccccccccccc";
const dir = mkdtempSync(join(tmpdir(), "pol-prepared-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const person = () => {
  const signer = secretKeySigner(randomSecretKey());
  return { signer, id: identityOf(`did:key:${signer.pub}`) };
};
const site = {
  v: 1,
  format: "garden",
  root: "home",
  pages: {
    home: {
      title: "",
      blocks: [
        { type: "paragraph", content: [{ text: "你好" }] },
        { type: "pageLink", props: { pageId: "work" } },
      ],
    },
    work: { title: "作品", blocks: [{ type: "bookmark", props: { url: "https://example.org", title: "一个链接" } }] },
  },
  card: {},
  profile: {},
  style: { theme: "paper" },
};
const write = (owner: string, more: Record<string, unknown>) =>
  writeFileSync(join(dir, `${owner}.json`), JSON.stringify({ owner, title: "一个花园", html: "<p>你好</p>", site, ...more }));
const rev = (n: string) => n.repeat(64);

async function ownTree(p: ReturnType<typeof person>, at: number, title: string): Promise<{ line: Line; id: string }> {
  const entry: Entry = {
    v: 3,
    type: "site/tree",
    by: p.id,
    key: `did:key:${p.signer.pub}`,
    deps: [],
    links: [],
    body: {
      plot: "",
      kind: "garden",
      site: { root: "x", pages: [{ id: "x", title, blocks: [] }] },
      files: { "/x.png": { hash: rev(String(at % 10)), mime: "image/png", size: 3 } },
    },
    at,
  };
  const signed = await signV3(p.signer, entry);
  const line = { tag: `site:${p.id.slice(0, 16)}`, raw: JSON.stringify(signed) };
  return { line, id: collect([line]).records.keys().next().value as string };
}

const sites = (done: readonly Conversion[], author: string) =>
  done.filter((c) => c.author === author && (c.type === "site/page" || c.type === "site/index"));

test("which prepared gardens V0.2 showed, which the person's own came after, and that every manifest is kept", async () => {
  const shown = person();
  const hidden = person();
  const ownLater = person();
  const incomplete = person();
  const over = person();
  const overTree = await ownTree(over, 1_760_000_000_000, "旧的");
  write(shown.id, { publication: { baseline: [], revision: rev("a") } });
  write(hidden.id, {});
  write(ownLater.id, { publication: { baseline: [], revision: rev("b") } });
  write(incomplete.id, { publication: { baseline: [], revision: rev("c") } });
  write(over.id, { publication: { baseline: [overTree.id], revision: rev("d") } });
  writeFileSync(join(dir, "not-a-garden.json"), "{");

  const later = await ownTree(ownLater, 1_760_000_000_001, "我的");
  const unfinished = await ownTree(incomplete, 1_760_000_000_002, "没传完");
  const corpus = collect([later.line, unfinished.line, overTree.line]);

  const folder = readPrepared(dir);
  expect(folder.gardens.map((g) => g.owner).sort()).toEqual([shown.id, ownLater.id, incomplete.id, over.id].sort());
  expect([...folder.files.keys()].sort()).toEqual([shown.id, hidden.id, ownLater.id, incomplete.id, over.id].sort());
  expect(folder.refused).toBe(1);

  const arrived = (owner: string) => owner !== incomplete.id;
  const { shown: on, ownFirst } = shownPrepared(folder.gardens, corpus, (owner) => arrived(owner));
  expect([...on.keys()].sort()).toEqual([shown.id, incomplete.id, over.id].sort());
  expect(ownFirst).toEqual([ownLater.id]);
  expect(shownPrepared(folder.gardens, corpus).ownFirst.sort()).toEqual([ownLater.id, incomplete.id].sort());
});

test("a prepared garden V0.2 showed is the person's garden in the reading and when they sign, in place of their own", async () => {
  const fresh = person();
  const over = person();
  const later = person();
  const overTree = await ownTree(over, 1_760_000_000_010, "旧的");
  const laterTree = await ownTree(later, 1_760_000_000_011, "我的");
  write(fresh.id, { publication: { baseline: [], revision: rev("e") } });
  write(over.id, { publication: { baseline: [overTree.id], revision: rev("f") } });
  write(later.id, { publication: { baseline: [], revision: rev("1") } });
  const corpus = collect([overTree.line, laterTree.line]);
  const mine = new Set([fresh.id, over.id, later.id]);
  const { shown } = shownPrepared(
    readPrepared(dir).gardens.filter((g) => mine.has(g.owner)),
    corpus,
  );
  const ctx = { city: CITY, cityDid: CITY_DID, successor: () => undefined, withheld: new Map(), prepared: shown } as const;

  const reading = convert(corpus, { ...ctx, reading: true }).done;
  const freshSite = sites(reading, fresh.id);
  expect(freshSite.filter((c) => c.type === "site/page").map((p) => [p.key, p.body.title, p.body.home ?? false])).toEqual([
    ["home", "花园", true],
    ["work", "作品", false],
  ]);
  const index = freshSite.find((c) => c.type === "site/index");
  expect(index?.body).toMatchObject({ kind: "garden", root: "home", pages: ["home", "work"], style: { theme: "paper" } });
  expect(index?.body.v02).toMatchObject({ id: rev("e"), cut: ["html"] });
  expect(index?.from).toEqual([rev("e")]);
  const overSite = sites(reading, over.id);
  expect(new Set(overSite.map((c) => (c.body.v02 as { id: string }).id))).toEqual(new Set([rev("f")]));
  expect(sites(reading, later.id).find((c) => c.type === "site/index")?.from).toEqual([laterTree.id]);

  const theirs = convert(corpus, ctx, over.id).done;
  expect(sites(theirs, over.id)).toEqual(overSite);
});

test("while the host cannot say whether there is a prepared garden, a device carries no root plot", async () => {
  const p = person();
  const tree = await ownTree(p, 1_760_000_000_020, "我的");
  const corpus = collect([tree.line]);
  const base = { city: CITY, cityDid: CITY_DID, successor: () => undefined, withheld: new Map() } as const;
  expect(sites(convert(corpus, { ...base, prepared: "unknown" }, p.id).done, p.id)).toEqual([]);
  expect(sites(convert(corpus, { ...base, prepared: new Map() }, p.id).done, p.id).length).toBeGreaterThan(0);
  expect(sites(convert(corpus, base, p.id).done, p.id).length).toBeGreaterThan(0);
});

test("no folder, no gardens", () => {
  expect(readPrepared("")).toEqual({ gardens: [], files: new Map(), refused: 0 });
});
