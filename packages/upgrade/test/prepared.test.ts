// The gardens V0.2's operator prepared (prepared.ts, zumind 0169): one shown by V0.2 becomes the person's garden
// in the city's reading; one never published, or one the person's own garden came after, does not.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { afterAll, expect, test } from "vitest";
import { collect, type Line } from "../src/corpus.ts";
import { carryPrepared, readPrepared } from "../src/prepared.ts";
import { type Entry, fingerprint, identityOf, signV3 } from "../src/v02.ts";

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
  writeFileSync(join(dir, `${owner}.json`), JSON.stringify({ owner, title: "一个园地", html: "<p>你好</p>", site, ...more }));

test("a published prepared garden is the person's garden; an unpublished one, and one the person's own came after, is not", async () => {
  const shown = person();
  const hidden = person();
  const ownLater = person();
  const rev = (n: string) => n.repeat(64);
  write(shown.id, { publication: { baseline: [], revision: rev("a") } });
  write(hidden.id, {});
  write(ownLater.id, { publication: { baseline: [], revision: rev("b") } });
  writeFileSync(join(dir, "not-a-garden.json"), "{");
  // The third person published a garden of their own after the operator's page: theirs comes first, as in V0.2.
  const entry: Entry = {
    v: 3,
    type: "site/tree",
    by: ownLater.id,
    key: `did:key:${ownLater.signer.pub}`,
    deps: [],
    links: [],
    body: { plot: "", kind: "garden", site: { root: "x", pages: [{ id: "x", title: "我的", blocks: [] }] } },
    at: 1_760_000_000_000,
  };
  const lines: Line[] = [{ tag: `site:${ownLater.id.slice(0, 16)}`, raw: JSON.stringify(await signV3(ownLater.signer, entry)) }];
  expect(fingerprint(entry)).toMatch(/^[0-9a-f]{64}$/);

  const read = readPrepared(dir);
  expect(read.gardens.map((g) => g.owner).sort()).toEqual([shown.id, ownLater.id].sort());
  expect(read.refused).toBe(1);
  const done = carryPrepared(read.gardens, collect(lines), CITY_DID, () => "老阿");
  expect(new Set(done.map((c) => c.author))).toEqual(new Set([shown.id]));
  const pages = done.filter((c) => c.type === "site/page");
  expect(pages.map((p) => [p.key, p.body.title, p.body.home ?? false])).toEqual([
    ["home", "老阿", true],
    ["work", "作品", false],
  ]);
  const index = done.find((c) => c.type === "site/index");
  expect(index?.body).toMatchObject({ kind: "garden", root: "home", pages: ["home", "work"], style: { theme: "paper" } });
  expect(index?.body.v02).toMatchObject({ id: rev("a"), cut: ["html"] });
});

test("no folder, no gardens", () => {
  expect(readPrepared("")).toEqual({ gardens: [], refused: 0 });
});
