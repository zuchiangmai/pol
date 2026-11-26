// The smoke check of a pol release, used by the rehearsal on a developer's
// machine (scripts/rehearse-release.sh) and by the production deploy, which
// runs it against the new release on a side port before switching
// (deploy/zuchiangmai.com/deploy.sh). It is a client only: it starts nothing.
//
//   node scripts/release-smoke.ts identity <file>
//       makes a throwaway identity (keys and its did:zu genesis, not yet sent
//       to any directory), writes it to <file>, prints its DID
//   node scripts/release-smoke.ts check <origin> --directory <url> [--headers] [--head] [--commit <sha>] [--write <identity file>] [--appointed <did>] [--upgrade]
//       read-only unless --write:
//         the page answers 200 with HTML, /sw.js and /precache.json answer
//         --commit: the page's version document (/version.json, scripts/version.ts) answers and names this
//         commit, the full SHA; with --headers, it is never kept either. Without --commit the document is
//         not asked for: a release built before there was one passes as it did
//         zu-svc answers; pol-city names the city; the city's DID document resolves in the directory
//         --headers: the cache headers nginx sets (page and /sw.js never kept, hashed files kept for good)
//         --head: the page's head is the city's card, filled by the host behind nginx (packages/city-head,
//         zumind 0173), as `head` below. Not for a release from before the host filled it (rollback.sh)
//         --write: sends the identity's genesis to the directory, resolves it, asks to join the
//         city, writes a record and reads it back through the host, and waits until the city
//         has admitted the identity and made it coordinator (the config's `appoint`)
//         --appointed: the city has made this DID coordinator exactly once (a restart signs nothing twice)
//         --upgrade: the import of V0.2's data (the `upgrade` row) is on and has run: its report
//         answers within ten minutes, with nothing failed. A row that did not start leaves the
//         host running without it, so the rest of the check would pass
//   node scripts/release-smoke.ts head <origin>
//       read-only: the home page's title is the name pol-city gives, and its tagline after it when it gives one
//       (zumind 0180), and it has the head's og: tags and its canonical link; a path of the app has the name alone
//       as its title and no canonical link; noindex whenever pol-city
//       says the city is off the public list; robots.txt and sitemap.xml answer, never with the page; both
//       pages' icon is the city's logo when the host's logo is a picture a search engine takes as a site's icon
//       (a square PNG or JPEG, @pol/contract/logo, zumind 0180), and never the logo when it is not
//
// --write changes the directory and the host it talks to. The production
// deploy never passes it; only the rehearsal does, against its own throwaway
// directory and host.
//
// Read-only, without --write and --appointed, it needs nothing but Node: @pol/zu
// is loaded only by what makes an identity or reads records, so the check runs
// from a checkout with no dependencies installed (the preview's check after a
// switch, scripts/preview-rollback.ts, is run from one). Nothing else is loaded
// by its package name: the logo's rule is read from its source by path, as it
// imports nothing, and the home page's title is worked out here
// (release-smoke.test.ts runs `head` from a copy with no node_modules).

import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Cid, Header, PlcOperation, ValueMap } from "@pol/zu";
import { readback } from "./version.ts";

/** The protocol library, loaded by the steps that sign, encode or decode. */
const zu = (): Promise<typeof import("@pol/zu")> => import("@pol/zu");
/** Which logo a search engine takes as a site's icon (@pol/contract/logo, by path: it imports nothing). */
const logos = (): Promise<typeof import("../packages/contract/src/logo.ts")> => import("../packages/contract/src/logo.ts");

/**
 * The title of the city's home page, as @pol/contract/routes' homeTitle writes it: the name, then " · " and the
 * tagline when there is one (zumind 0180). Not imported: routes.ts loads the protocol library.
 */
function homeTitle(name: string, tagline: string): string {
  const line = tagline.trim();
  return line === "" ? name : `${name} · ${line}`;
}

interface Identity {
  readonly did: string;
  readonly secret: string;
  readonly op: PlcOperation;
}

class SmokeError extends Error {}

function fail(what: string): never {
  throw new SmokeError(what);
}

function ok(what: string): void {
  console.log(`ok   ${what}`);
}

async function get(url: string, init?: RequestInit): Promise<Response> {
  // A host importing V0.2's data on its start (the upgrade row) may not answer for a minute: a request that times
  // out or finds nothing listening is asked again, for up to two minutes, before it fails the check.
  const until = Date.now() + 120_000;
  for (;;) {
    try {
      return await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      if (Date.now() >= until) return fail(`${url}: ${err instanceof Error ? err.message : String(err)}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function expectStatus(url: string, status: number): Promise<Response> {
  const res = await get(url);
  if (res.status !== status) fail(`${url}: ${res.status}, expected ${status}`);
  return res;
}

function cacheControl(res: Response): string {
  return (res.headers.get("cache-control") ?? "").toLowerCase();
}

async function makeIdentity(file: string): Promise<void> {
  const { createGenesis, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner, toHex } = await zu();
  const secret = randomSecretKey();
  const { did, op } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [secretKeySigner(secret).pub],
  });
  const identity: Identity = { did, secret: toHex(secret), op };
  writeFileSync(file, `${JSON.stringify(identity)}\n`, { mode: 0o600 });
  console.log(did);
}

/** The page, its worker and its file list; with `headers`, what nginx says about keeping them. */
async function checkPage(origin: string, headers: boolean): Promise<void> {
  const page = await expectStatus(`${origin}/`, 200);
  const html = await page.text();
  if (!/<script/i.test(html)) fail(`${origin}/: no <script> in the page`);
  ok("page 200");
  // Any path of the app is the page too (/@name, /login): the shell draws it.
  await expectStatus(`${origin}/@smoke-check`, 200);
  ok("a path of the app answers with the page");
  const sw = await expectStatus(`${origin}/sw.js`, 200);
  const precache = await expectStatus(`${origin}/precache.json`, 200);
  const files = (await precache.json()) as unknown;
  if (!Array.isArray(files) || files.length === 0) fail("/precache.json lists no files");
  ok(`sw.js and precache.json (${files.length} files)`);
  if (!headers) return;
  for (const [what, res] of [
    ["the page", page],
    ["/sw.js", sw],
    ["/precache.json", precache],
  ] as const) {
    if (!cacheControl(res).includes("no-cache")) fail(`${what}: Cache-Control is "${cacheControl(res)}", expected no-cache`);
  }
  const hashed = files.find((f): f is string => typeof f === "string" && /^\/assets\/.+-[A-Za-z0-9_-]{8}\.js$/.test(f));
  if (hashed === undefined) fail("/precache.json lists no hashed script");
  const asset = await expectStatus(`${origin}${hashed}`, 200);
  if (!cacheControl(asset).includes("immutable")) fail(`${hashed}: Cache-Control is "${cacheControl(asset)}", expected immutable`);
  await expectStatus(`${origin}/assets/no-such-file-00000000.js`, 404);
  ok("cache headers: page and worker asked again each time, hashed files kept for good, a missing file is 404");
}

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** The page's head is the city's card (packages/city-head, zumind 0173), filled by the host behind nginx. */
async function checkHead(origin: string): Promise<void> {
  const card = (await (await expectStatus(`${origin}/.well-known/pol-city`, 200)).json()) as {
    name?: unknown;
    tagline?: unknown;
    listed?: unknown;
  };
  const name = typeof card.name === "string" ? card.name : "";
  const tagline = typeof card.tagline === "string" ? card.tagline : "";
  const escaped = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
  const read = async (path: string, expected: string) => {
    const title = escaped(expected);
    const html = await (await expectStatus(`${origin}${path}`, 200)).text();
    const said = /<title>([^<]*)<\/title>/i.exec(html)?.[1];
    if (name !== "" && said !== title) fail(`${origin}${path}: the title is "${said ?? ""}", not "${title}"`);
    if (!html.includes('<meta property="og:type" content="website">')) fail(`${origin}${path}: the head is not filled (no og:type)`);
    if (card.listed === false && !html.includes('<meta name="robots" content="noindex">'))
      fail(`${origin}${path}: the city is off the public list, and the page has no noindex`);
    return html;
  };
  const home = await read("/", homeTitle(name, tagline));
  if (!home.includes('<link rel="canonical"')) fail(`${origin}/: no canonical link`);
  const other = await read("/@smoke-check", name);
  if (other.includes('<link rel="canonical"')) fail(`${origin}/@smoke-check: a canonical link`);
  // The page's icon: the logo, at the address its version names, when a search engine takes it as a site's icon.
  const logo = await get(`${origin}/.well-known/pol-head/logo`);
  const picture = logo.status === 200 ? new Uint8Array(await logo.arrayBuffer()) : undefined;
  const icon = picture && (await logos()).iconType((logo.headers.get("content-type") ?? "").split(";")[0] ?? "", picture);
  const at = `/.well-known/pol-head/logo?v=${(logo.headers.get("etag") ?? "").replace(/"/g, "")}`;
  for (const [path, html] of [
    ["/", home],
    ["/@smoke-check", other],
  ] as const) {
    const link = /<link\b[^>]*\srel="icon"[^>]*>/i.exec(html)?.[0] ?? "";
    if (icon && !(link.includes(`href="${at}"`) && link.includes(`type="${icon}"`)))
      fail(`${origin}${path}: the icon is not the city's logo (${icon} at ${at}): ${link}`);
    if (!icon && link.includes("/.well-known/pol-head/logo"))
      fail(`${origin}${path}: the icon is a logo a search engine does not take: ${link}`);
  }
  const noindex = home.includes('<meta name="robots" content="noindex">');
  const robots = await (await expectStatus(`${origin}/robots.txt`, 200)).text();
  if (!robots.startsWith("User-agent: *")) fail(`${origin}/robots.txt: not the host's: ${JSON.stringify(robots.slice(0, 40))}`);
  const sitemap = await (await expectStatus(`${origin}/sitemap.xml`, 200)).text();
  if (!sitemap.includes("<urlset")) fail(`${origin}/sitemap.xml: not the host's: ${JSON.stringify(sitemap.slice(0, 40))}`);
  if (noindex && sitemap.includes("<url>")) fail(`${origin}/sitemap.xml: lists an address of a site kept out of search engines`);
  const iconSaid = icon
    ? `the icon is the city's logo (${icon})`
    : picture
      ? "the logo is not an icon, the icon is pol's"
      : "no logo, the icon is pol's";
  ok(
    `the page's head is the city's card: "${name}"${tagline === "" ? "" : ` with the tagline "${tagline}" on the home page`}, ${noindex ? "noindex" : "indexed"}; ${iconSaid}; robots.txt and sitemap.xml are the host's`,
  );
}

/** The page says it is built from `expected`; with `headers`, nginx has the browser ask for that again each time. */
async function checkVersion(origin: string, expected: string, headers: boolean): Promise<void> {
  const url = `${origin}/version.json`;
  const res = await get(url);
  const read = readback(res.status, await res.text(), expected);
  if ("problem" in read) fail(`${url}: ${read.problem}`);
  if (headers && !cacheControl(res).includes("no-cache")) fail(`/version.json: Cache-Control is "${cacheControl(res)}", expected no-cache`);
  const { commit, builtAt, dirty } = read.version;
  ok(`version.json: built from ${commit} at ${builtAt}${dirty ? ", from a tree with uncommitted changes" : ""}`);
}

async function resolveDocument(directory: string, did: string): Promise<Record<string, unknown>> {
  const res = await expectStatus(`${directory}/${did}`, 200);
  const doc = (await res.json()) as Record<string, unknown>;
  if (doc.id !== did) fail(`${directory}/${did}: the document is of ${String(doc.id)}`);
  return doc;
}

/** What the host holds for a query, decoded. */
async function query(origin: string, params: string): Promise<{ recs: Header[]; blocks: Record<string, ValueMap> }> {
  const { decode } = await zu();
  const res = await expectStatus(`${origin}/.well-known/zu-recs?${params}`, 200);
  const got = decode(new Uint8Array(await res.arrayBuffer())) as { recs?: Header[]; blocks?: Record<string, ValueMap> };
  return { recs: got.recs ?? [], blocks: got.blocks ?? {} };
}

async function deliver(origin: string, header: Header, body: ValueMap): Promise<string> {
  const { bodyCid, decode, encode, recordCid } = await zu();
  const res = await get(`${origin}/.well-known/zu-recs`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } }).slice(),
  });
  if (res.status !== 200) fail(`zu-recs POST: ${res.status}`);
  const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
  return stat[recordCid(header).toString()] ?? "missing";
}

async function waitFor(what: string, test: () => Promise<boolean>, ms = 10_000): Promise<void> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  fail(`${what}: not within ${ms / 1000} s`);
}

/** An identity is made, joins the city, writes a record and reads it back; the city admits and appoints it. */
async function checkWrite(origin: string, directory: string, city: string, file: string): Promise<void> {
  const { bodyCid, fromHex, ROLE_TYPE, recordCid, secretKeySigner, signRecord, submitOperation } = await zu();
  const identity = JSON.parse(readFileSync(file, "utf8")) as Identity;
  const signer = secretKeySigner(fromHex(identity.secret));
  await submitOperation(directory, identity.did, identity.op);
  const doc = await resolveDocument(directory, identity.did);
  if (!JSON.stringify(doc).includes(signer.pub)) fail("the identity's DID document does not carry its key");
  ok("an identity was made and its DID document resolves");

  const note: ValueMap = { text: "release smoke check" };
  const header = await signRecord(
    { by: identity.did, to: identity.did, type: "pol/note", key: `smoke-${Date.now()}`, at: Date.now(), body: bodyCid(note) },
    signer,
  );
  const word = await deliver(origin, header, note);
  if (word !== "ok") fail(`the host answered "${word}" for a record`);
  const back = await query(origin, `by=${encodeURIComponent(identity.did)}&type=pol/note&all`);
  const cid = recordCid(header).toString();
  if (!back.recs.some((h) => recordCid(h).toString() === cid)) fail("the record written is not in the host's answer");
  if (back.blocks[bodyCid(note).toString()]?.text !== note.text) fail("the record's body did not come back");
  ok("a record was written and read back through the host");

  const latest = await query(origin, `to=${encodeURIComponent(city)}&type=${ROLE_TYPE}&n=1`);
  const prev: Cid[] = latest.recs[0] ? [recordCid(latest.recs[0])] : [];
  const join: ValueMap = { who: identity.did, kind: "resident", ok: true };
  const joinHeader = await signRecord(
    { by: identity.did, to: city, type: ROLE_TYPE, key: `join-${Date.now()}`, at: Date.now(), prev, body: bodyCid(join) },
    signer,
  );
  const joined = await deliver(origin, joinHeader, join);
  if (joined !== "ok") fail(`the host answered "${joined}" for the join`);
  await waitFor("the city admits and appoints the listed person", async () => {
    const roles = await query(origin, `to=${encodeURIComponent(city)}&type=${ROLE_TYPE}&all`);
    const admitted = roles.recs.some((h) => {
      const body = h.body === null ? undefined : roles.blocks[h.body.toString()];
      return h.by === city && body?.who === identity.did && body.kind === "resident" && body.ok === true;
    });
    return admitted && (await appointments(origin, city, identity.did)) === 1;
  });
  ok("the city admitted the listed person and made them coordinator");
}

/** How many times the city has signed `who` in as coordinator. */
async function appointments(origin: string, city: string, who: string): Promise<number> {
  const { ROLE_TYPE } = await zu();
  const roles = await query(origin, `to=${encodeURIComponent(city)}&type=${ROLE_TYPE}&all`);
  return roles.recs.filter((h) => {
    const body = h.body === null ? undefined : roles.blocks[h.body.toString()];
    return h.by === city && body?.who === who && body.kind === "coordinator" && body.ok === true;
  }).length;
}

/** The import of V0.2's data has run on this host, and nothing in it failed. */
async function checkUpgrade(origin: string): Promise<void> {
  const url = `${origin}/.well-known/pol-upgrade/report`;
  let report: { records?: unknown; refused?: unknown; archived?: { signed?: unknown; same?: unknown; failed?: unknown } } = {};
  await waitFor(
    "the import of V0.2's data (the upgrade row) reports",
    async () => {
      const res = await get(url);
      if (res.status !== 200) return false;
      report = (await res.json()) as typeof report;
      return true;
    },
    600_000,
  );
  if (!Array.isArray(report.refused) || report.archived?.failed !== 0) fail(`${url}: the import failed: ${JSON.stringify(report)}`);
  ok(
    `the import of V0.2's data ran: ${String(report.records)} records, ${String(report.archived.signed)} signed now, ${String(report.archived.same)} already`,
  );
}

async function check(
  origin: string,
  directory: string,
  headers: boolean,
  write: string | undefined,
  appointed: string | undefined,
  upgrade = false,
  commit?: string,
  head = false,
): Promise<void> {
  await checkPage(origin, headers);
  if (commit !== undefined) await checkVersion(origin, commit, headers);
  await expectStatus(`${origin}/.well-known/zu-svc`, 200);
  ok("zu-svc 200");
  const card = (await (await expectStatus(`${origin}/.well-known/pol-city`, 200)).json()) as { did?: unknown; name?: unknown };
  if (typeof card.did !== "string") fail("pol-city names no city");
  ok(`pol-city: ${card.did} "${String(card.name ?? "")}"`);
  const doc = await resolveDocument(directory, card.did);
  if (!JSON.stringify(doc.service ?? []).includes('"city"')) fail("the city's DID document has no #pol service of type city");
  ok("the city's DID document resolves, marked as a city");
  if (head) await checkHead(origin);
  if (upgrade) await checkUpgrade(origin);
  if (write !== undefined) await checkWrite(origin, directory, card.did, write);
  if (appointed !== undefined) {
    const n = await appointments(origin, card.did, appointed);
    if (n !== 1) fail(`the city has appointed ${appointed} ${n} times, expected once`);
    ok("the listed coordinator is appointed once");
  }
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      directory: { type: "string" },
      headers: { type: "boolean" },
      write: { type: "string" },
      appointed: { type: "string" },
      upgrade: { type: "boolean" },
      commit: { type: "string" },
      head: { type: "boolean" },
    },
  });
  const [command, target] = positionals;
  if (command === "identity" && target !== undefined) return makeIdentity(target);
  if (command === "head" && target !== undefined) return checkHead(target.replace(/\/$/, ""));
  if (command === "check" && target !== undefined && values.directory !== undefined) {
    return check(
      target.replace(/\/$/, ""),
      values.directory.replace(/\/$/, ""),
      values.headers === true,
      values.write,
      values.appointed,
      values.upgrade === true,
      values.commit,
      values.head === true,
    );
  }
  console.error(
    "usage: release-smoke.ts identity <file>\n       release-smoke.ts check <origin> --directory <url> [--headers] [--head] [--commit <sha>] [--write <identity file>] [--appointed <did>] [--upgrade]\n       release-smoke.ts head <origin>",
  );
  process.exit(2);
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(`FAIL ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
