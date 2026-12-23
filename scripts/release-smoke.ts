import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import type { Cid, Header, PlcOperation, ValueMap } from "@pol/zu";
import { readback } from "./version.ts";

const zu = (): Promise<typeof import("@pol/zu")> => import("@pol/zu");
const logos = (): Promise<typeof import("../packages/contract/src/logo.ts")> => import("../packages/contract/src/logo.ts");

function homeTitle(name: string, tagline: string): string {
  const line = tagline.trim();
  return line === "" ? name : `${name} — ${line}`;
}

interface Identity {
  readonly did: string;
  readonly secret: string;
  readonly op: PlcOperation;
}

class SmokeError extends Error {}

function readMsEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback;
}

const HEAD_FILES_WAIT_MS = readMsEnv("POL_SMOKE_WAIT_MS", 60_000);
const TRANSIENT_RETRY_WAIT_MS = readMsEnv("POL_SMOKE_TRANSIENT_MS", 18_000);
const POLL_INTERVAL_MS = readMsEnv("POL_SMOKE_POLL_MS", 250);
const MAX_TRANSIENT_BACKOFF_MS = 2_000;
const TRANSIENT_GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);
const TRANSIENT_PAGE_STATUSES: ReadonlySet<number> = new Set([404, 502, 503, 504]);

function fail(what: string): never {
  throw new SmokeError(what);
}

function ok(what: string): void {
  console.log(`ok   ${what}`);
}

async function get(url: string, init?: RequestInit, waitMs = 120_000): Promise<Response> {
  const until = Date.now() + waitMs;
  for (;;) {
    try {
      const remaining = until - Date.now();
      return await fetch(url, { ...init, signal: AbortSignal.timeout(Math.min(10_000, Math.max(1_000, remaining))) });
    } catch (err) {
      if (Date.now() >= until) return fail(`${url}: ${err instanceof Error ? err.message : String(err)}`);
      const wait = Math.min(1_000, Math.max(0, until - Date.now()));
      if (wait <= 0) return fail(`${url}: ${err instanceof Error ? err.message : String(err)}`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

export async function getSettled(
  url: string,
  avoidTransient = true,
  waitMs = TRANSIENT_RETRY_WAIT_MS,
  baseDelayMs = POLL_INTERVAL_MS,
): Promise<Response> {
  const until = Date.now() + waitMs;
  for (let attempt = 1; ; attempt++) {
    const remaining = until - Date.now();
    const res = await get(url, undefined, Math.max(1_000, remaining));
    if (!avoidTransient || !TRANSIENT_GATEWAY_STATUSES.has(res.status) || Date.now() >= until) return res;
    const delay = Math.min(MAX_TRANSIENT_BACKOFF_MS, baseDelayMs * 2 ** (attempt - 1));
    const wait = Math.min(delay, Math.max(0, until - Date.now()));
    if (wait <= 0) return res;
    await new Promise((r) => setTimeout(r, wait));
  }
}

async function parseReadyPending(res: Response): Promise<string[] | undefined> {
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!type.includes("application/json")) return undefined;
  try {
    const parsed = (await res.json()) as { ready?: unknown; pending?: unknown };
    if (Array.isArray(parsed.pending)) return parsed.pending.filter((x): x is string => typeof x === "string");
  } catch {}
  return undefined;
}

export async function waitReady(origin: string, waitMs = HEAD_FILES_WAIT_MS, baseDelayMs = POLL_INTERVAL_MS): Promise<void> {
  const readyUrl = `${origin}/.well-known/pol-ready`;
  const fallbackUrl = `${origin}/.well-known/zu-svc`;
  const until = Date.now() + waitMs;
  let fallback = false;
  let lastReason = "no response";
  for (let attempt = 1; ; attempt++) {
    const url = fallback ? fallbackUrl : readyUrl;
    let res: Response | undefined;
    try {
      const remaining = until - Date.now();
      res = await fetch(url, { signal: AbortSignal.timeout(Math.min(10_000, Math.max(1_000, remaining))) });
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
    }
    if (res !== undefined) {
      if (!fallback && res.status === 404) {
        fallback = true;
        lastReason = "pol-ready 404";
        continue;
      }
      if (res.status === 200) {
        if (!fallback) {
          const type = (res.headers.get("content-type") ?? "").toLowerCase();
          let readyFlag: unknown = true;
          if (type.includes("application/json")) {
            try {
              const body = (await res.json()) as { ready?: unknown; pending?: unknown };
              readyFlag = body.ready;
              if (readyFlag === false) {
                const pending = Array.isArray(body.pending) ? body.pending.filter((x): x is string => typeof x === "string") : [];
                lastReason = pending.length > 0 ? `ready=false (pending: ${pending.join(", ")})` : "ready=false";
              }
            } catch {
              readyFlag = true;
            }
          }
          if (readyFlag !== false) {
            ok("pol-ready 200");
            return;
          }
        } else {
          ok("zu-svc 200 (pol-ready 404 fallback)");
          return;
        }
      } else if (TRANSIENT_GATEWAY_STATUSES.has(res.status) || (fallback && res.status === 404)) {
        const pending = res.status === 503 ? await parseReadyPending(res) : undefined;
        lastReason = pending && pending.length > 0 ? `${res.status} (pending: ${pending.join(", ")})` : String(res.status);
      } else {
        fail(`${url}: ${res.status}, expected 200`);
      }
    }
    if (Date.now() >= until) {
      fail(`${url}: not ready within ${waitMs / 1000}s (last: ${lastReason})`);
    }
    const delay = Math.min(1_000, baseDelayMs * 2 ** (attempt - 1));
    const wait = Math.min(delay, Math.max(0, until - Date.now()));
    if (wait <= 0) fail(`${url}: not ready within ${waitMs / 1000}s (last: ${lastReason})`);
    await new Promise((r) => setTimeout(r, wait));
  }
}

function assertStatus(url: string, res: Response, status: number): Response {
  if (res.status !== status) fail(`${url}: ${res.status}, expected ${status}`);
  return res;
}

async function expectStatus(url: string, status: number): Promise<Response> {
  const res = await getSettled(url, !TRANSIENT_GATEWAY_STATUSES.has(status));
  return assertStatus(url, res, status);
}

async function pollStatusWithin(url: string, status: number, waitMs: number, pollMs = POLL_INTERVAL_MS): Promise<Response> {
  const until = Date.now() + waitMs;
  for (;;) {
    const remaining = until - Date.now();
    const res = await get(url, undefined, Math.max(1_000, remaining));
    if (res.status === status || Date.now() >= until) return res;
    const wait = Math.min(pollMs, Math.max(0, until - Date.now()));
    if (wait <= 0) return res;
    await new Promise((r) => setTimeout(r, wait));
  }
}

function isStaticShellFallback(html: string): boolean {
  return html.includes("<title>Polis</title>") && !html.includes('property="og:type"');
}

export async function pollPageSettled(
  url: string,
  waitMs = HEAD_FILES_WAIT_MS,
  pollMs = POLL_INTERVAL_MS,
): Promise<{ readonly res: Response; readonly html: string }> {
  const until = Date.now() + waitMs;
  for (;;) {
    const remaining = until - Date.now();
    const res = await get(url, undefined, Math.max(1_000, remaining));
    let html = "";
    if (res.status === 200) {
      html = await res.text();
      if (!isStaticShellFallback(html) || Date.now() >= until) return { res, html };
    } else if (!TRANSIENT_PAGE_STATUSES.has(res.status) || Date.now() >= until) {
      return { res, html };
    }
    const wait = Math.min(pollMs, Math.max(0, until - Date.now()));
    if (wait <= 0) return { res, html };
    await new Promise((r) => setTimeout(r, wait));
  }
}

async function pollMissingPage(url: string, waitMs: number, pollMs = POLL_INTERVAL_MS): Promise<Response> {
  const until = Date.now() + waitMs;
  for (;;) {
    const remaining = until - Date.now();
    const res = await get(url, undefined, Math.max(1_000, remaining));
    if (res.status === 404) return res;
    if (res.status === 200) {
      const body = await res.text();
      if (!isStaticShellFallback(body) || Date.now() >= until) return res;
    } else if (!TRANSIENT_GATEWAY_STATUSES.has(res.status) || Date.now() >= until) {
      return res;
    }
    const wait = Math.min(pollMs, Math.max(0, until - Date.now()));
    if (wait <= 0) return res;
    await new Promise((r) => setTimeout(r, wait));
  }
}

function cacheControl(res: Response): string {
  return (res.headers.get("cache-control") ?? "").toLowerCase();
}

export function verifyWorkerCacheHeader(what: string, headerValue: string): void {
  const cc = headerValue.toLowerCase();
  if (cc.includes("max-age=") || (!cc.includes("no-cache") && !cc.includes("no-store"))) {
    fail(`${what}: Cache-Control is "${cc}", expected no-cache or no-store without max-age`);
  }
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

async function checkPage(origin: string, headers: boolean): Promise<void> {
  const missing = `${origin}/@smoke-check`;
  const [page, , missingRes, sw, precache] = await Promise.all([
    expectStatus(`${origin}/`, 200),
    expectStatus(`${origin}/settings`, 200),
    pollMissingPage(missing, HEAD_FILES_WAIT_MS),
    expectStatus(`${origin}/sw.js`, 200),
    expectStatus(`${origin}/precache.json`, 200),
  ]);
  assertStatus(missing, missingRes, 404);
  const [html, files] = await Promise.all([page.text(), precache.json() as Promise<unknown>]);
  if (!/<script/i.test(html)) fail(`${origin}/: no <script> in the page`);
  ok("page 200");
  ok("a path of the app answers with the page, and a missing path answers 404");
  if (!Array.isArray(files) || files.length === 0) fail("/precache.json lists no files");
  ok(`sw.js and precache.json (${files.length} files)`);
  if (!headers) return;
  if (!cacheControl(page).includes("no-cache")) fail(`the page: Cache-Control is "${cacheControl(page)}", expected no-cache`);
  for (const [what, res] of [
    ["/sw.js", sw],
    ["/precache.json", precache],
  ] as const) {
    if (!cacheControl(res).includes("no-cache")) fail(`${what}: Cache-Control is "${cacheControl(res)}", expected no-cache`);
    verifyWorkerCacheHeader(what, cacheControl(res));
  }
  const hashed = files.find((f): f is string => typeof f === "string" && /^\/assets\/.+-[A-Za-z0-9_-]{8}\.js$/.test(f));
  if (hashed === undefined) fail("/precache.json lists no hashed script");
  const [asset] = await Promise.all([
    expectStatus(`${origin}${hashed}`, 200),
    expectStatus(`${origin}/assets/no-such-file-00000000.js`, 404),
  ]);
  if (!cacheControl(asset).includes("immutable")) fail(`${hashed}: Cache-Control is "${cacheControl(asset)}", expected immutable`);
  ok("cache headers: page and worker asked again each time, hashed files kept for good, a missing file is 404");
}

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

async function checkHead(origin: string, waitReadiness = true): Promise<void> {
  if (waitReadiness) await waitReady(origin);
  const robotsPromise = pollStatusWithin(`${origin}/robots.txt`, 200, HEAD_FILES_WAIT_MS);
  const sitemapPromise = pollStatusWithin(`${origin}/sitemap.xml`, 200, HEAD_FILES_WAIT_MS);
  const [cardRes, homePage, otherPage, missingRes, logo, publicSw] = await Promise.all([
    getSettled(`${origin}/.well-known/pol-city`),
    pollPageSettled(`${origin}/`, HEAD_FILES_WAIT_MS),
    pollPageSettled(`${origin}/settings`, HEAD_FILES_WAIT_MS),
    pollMissingPage(`${origin}/@smoke-check`, HEAD_FILES_WAIT_MS),
    getSettled(`${origin}/.well-known/pol-head/logo`),
    origin.startsWith("https://") ? getSettled(`${origin}/sw.js`) : Promise.resolve(undefined),
  ]);
  const { res: homeRes, html: home } = homePage;
  const { res: otherRes, html: other } = otherPage;
  assertStatus(`${origin}/.well-known/pol-city`, cardRes, 200);
  assertStatus(`${origin}/`, homeRes, 200);
  assertStatus(`${origin}/settings`, otherRes, 200);
  if (logo.status !== 200 && logo.status !== 404) {
    fail(`${origin}/.well-known/pol-head/logo: ${logo.status}, expected 200 or 404`);
  }
  const [card, picture] = await Promise.all([
    cardRes.json() as Promise<{ name?: unknown; tagline?: unknown; listed?: unknown }>,
    logo.status === 200 ? logo.arrayBuffer().then((buf) => new Uint8Array(buf)) : Promise.resolve(undefined),
  ]);
  const name = typeof card.name === "string" ? card.name : "";
  const tagline = typeof card.tagline === "string" ? card.tagline : "";
  const escaped = (text: string): string => text.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
  const validatePage = (path: string, html: string, expected: string): void => {
    const title = escaped(expected);
    const said = /<title>([^<]*)<\/title>/i.exec(html)?.[1];
    if (name !== "" && said !== title) fail(`${origin}${path}: the title is "${said ?? ""}", not "${title}"`);
    if (!html.includes('<meta property="og:type" content="website">')) fail(`${origin}${path}: the head is not filled (no og:type)`);
    if (card.listed === false && !html.includes('<meta name="robots" content="noindex">'))
      fail(`${origin}${path}: the city is off the public list, and the page has no noindex`);
  };
  validatePage("/", home, homeTitle(name, tagline));
  if (!home.includes('<link rel="canonical"')) fail(`${origin}/: no canonical link`);
  validatePage("/settings", other, name);
  if (other.includes('<link rel="canonical"')) fail(`${origin}/settings: a canonical link`);
  assertStatus(`${origin}/@smoke-check`, missingRes, 404);
  if (publicSw !== undefined) {
    assertStatus(`${origin}/sw.js`, publicSw, 200);
    verifyWorkerCacheHeader(`${origin}/sw.js`, cacheControl(publicSw));
  }
  const icon = picture && (await logos()).iconType((logo.headers.get("content-type") ?? "").split(";")[0] ?? "", picture);
  const at = `/.well-known/pol-head/logo?v=${(logo.headers.get("etag") ?? "").replace(/"/g, "")}`;
  for (const [path, html] of [
    ["/", home],
    ["/settings", other],
  ] as const) {
    const link = /<link\b[^>]*\srel="icon"[^>]*>/i.exec(html)?.[0] ?? "";
    if (icon && !(link.includes(`href="${at}"`) && link.includes(`type="${icon}"`)))
      fail(`${origin}${path}: the icon is not the city's logo (${icon} at ${at}): ${link}`);
    if (!icon && link.includes("/.well-known/pol-head/logo"))
      fail(`${origin}${path}: the icon is a logo a search engine does not take: ${link}`);
  }
  const [robotsRes, sitemapRes] = await Promise.all([robotsPromise, sitemapPromise]);
  if (robotsRes.status !== 200) fail(`${origin}/robots.txt: ${robotsRes.status}, expected 200 within ${HEAD_FILES_WAIT_MS / 1000}s`);
  if (sitemapRes.status !== 200) fail(`${origin}/sitemap.xml: ${sitemapRes.status}, expected 200 within ${HEAD_FILES_WAIT_MS / 1000}s`);
  const [robots, sitemap] = await Promise.all([robotsRes.text(), sitemapRes.text()]);
  const noindex = home.includes('<meta name="robots" content="noindex">');
  if (!robots.startsWith("User-agent: *")) fail(`${origin}/robots.txt: not the host's: ${JSON.stringify(robots.slice(0, 40))}`);
  if (!sitemap.includes("<sitemapindex") && !sitemap.includes("<urlset"))
    fail(`${origin}/sitemap.xml: not the host's: ${JSON.stringify(sitemap.slice(0, 40))}`);
  if (noindex && (sitemap.includes("<url>") || sitemap.includes("<sitemap>")))
    fail(`${origin}/sitemap.xml: lists an address of a site kept out of search engines`);
  const iconSaid = icon
    ? `the icon is the city's logo (${icon})`
    : picture
      ? "the logo is not an icon, the icon is pol's"
      : "no logo, the icon is pol's";
  ok(
    `the page's head is the city's card: "${name}"${tagline === "" ? "" : ` with the tagline "${tagline}" on the home page`}, ${noindex ? "noindex" : "indexed"}; ${iconSaid}; robots.txt and sitemap.xml are the host's`,
  );
}

async function checkVersion(origin: string, expected: string, headers: boolean): Promise<void> {
  const url = `${origin}/version.json`;
  const res = await getSettled(url);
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

async function appointments(origin: string, city: string, who: string): Promise<number> {
  const { ROLE_TYPE } = await zu();
  const roles = await query(origin, `to=${encodeURIComponent(city)}&type=${ROLE_TYPE}&all`);
  return roles.recs.filter((h) => {
    const body = h.body === null ? undefined : roles.blocks[h.body.toString()];
    return h.by === city && body?.who === who && body.kind === "coordinator" && body.ok === true;
  }).length;
}

export interface UpgradeReport {
  readonly records?: unknown;
  readonly refused?: unknown;
  readonly archived?: { readonly signed?: unknown; readonly same?: unknown; readonly failed?: unknown };
  readonly files?: { readonly stored?: unknown; readonly held?: unknown; readonly failed?: unknown; readonly missing?: unknown };
  readonly as?: { readonly signed?: unknown; readonly same?: unknown; readonly failed?: unknown };
}

export function verifyUpgradeReport(url: string, report: UpgradeReport): void {
  if (!Array.isArray(report.refused) || report.archived?.failed !== 0 || report.files?.failed !== 0 || report.as?.failed !== 0) {
    fail(`${url}: the import failed: ${JSON.stringify(report)}`);
  }
}

async function checkUpgrade(origin: string): Promise<void> {
  const url = `${origin}/.well-known/pol-upgrade/report`;
  let report: UpgradeReport = {};
  await waitFor(
    "the import of V0.2's data (the upgrade row) reports",
    async () => {
      const res = await get(url);
      if (res.status !== 200) return false;
      report = (await res.json()) as UpgradeReport;
      return true;
    },
    600_000,
  );
  verifyUpgradeReport(url, report);
  ok(
    `the import of V0.2's data ran: ${String(report.records)} records, ${String(report.archived?.signed)} signed now, ${String(report.archived?.same)} already, ${String(report.files?.stored ?? 0)} files stored, ${String(report.as?.signed ?? 0)} readings signed`,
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
  await waitReady(origin);
  const verifyCity = async (): Promise<string> => {
    const card = (await (await expectStatus(`${origin}/.well-known/pol-city`, 200)).json()) as { did?: unknown; name?: unknown };
    if (typeof card.did !== "string") fail("pol-city names no city");
    ok(`pol-city: ${card.did} "${String(card.name ?? "")}"`);
    const doc = await resolveDocument(directory, card.did);
    if (!JSON.stringify(doc.service ?? []).includes('"city"')) fail("the city's DID document has no #pol service of type city");
    ok("the city's DID document resolves, marked as a city");
    return card.did;
  };
  const [, , , cityDid] = await Promise.all([
    checkPage(origin, headers),
    commit !== undefined ? checkVersion(origin, commit, headers) : Promise.resolve(),
    expectStatus(`${origin}/.well-known/zu-svc`, 200).then(() => ok("zu-svc 200")),
    verifyCity(),
    upgrade ? checkUpgrade(origin) : Promise.resolve(),
  ]);
  const verifyAppointed = async (): Promise<void> => {
    if (appointed === undefined) return;
    const n = await appointments(origin, cityDid, appointed);
    if (n !== 1) fail(`the city has appointed ${appointed} ${n} times, expected once`);
    ok("the listed coordinator is appointed once");
  };
  if (write !== undefined) {
    if (head) await checkHead(origin, false);
    await checkWrite(origin, directory, cityDid, write);
    await verifyAppointed();
    return;
  }
  await Promise.all([head ? checkHead(origin, false) : Promise.resolve(), verifyAppointed()]);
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

if (import.meta.main) {
  main().then(
    () => process.exit(0),
    (err: unknown) => {
      console.error(`FAIL ${err instanceof Error ? err.message : String(err)}`);
      process.exit(1);
    },
  );
}
