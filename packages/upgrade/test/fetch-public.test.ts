import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
// @ts-expect-error: a plain script, with no types.
import { fetchPublic } from "../scripts/fetch-public.mjs";
import { collect } from "../src/corpus.ts";
import { readDidFiles, readKeep } from "../src/host.ts";
import { solaCity } from "./sola-city.ts";

let server: Server | undefined;
let dir: string;

afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const SCID = "Q".repeat(46);

test("the public records of a V0.2 site, page by page, laid out as V0.2 keeps them; GET only; a dropped line is asked again", async () => {
  const made = await solaCity();
  const recs = made.lines.map((l) => JSON.parse(l.raw) as { e: { type: string } });
  const events = recs.filter((r) => r.e.type === "ev/event");
  const someone = made.who.a;
  const log = `${JSON.stringify({ parameters: { scid: SCID }, state: { id: `did:webvh:${SCID}:x:${someone.slice(0, 16)}` } })}\n`;
  const pages = (list: unknown[], since: number) => {
    const page = list.slice(since, since + 4);
    return { recs: page, n: since + page.length, more: since + page.length < list.length, hid: since === 0 ? ["x"] : [] };
  };
  const withDid = [...recs, { e: { type: "id/did", by: someone } }];
  const methods = new Set<string>();
  let dropped = false;
  server = createServer((req, res) => {
    methods.add(req.method ?? "");
    const url = new URL(req.url ?? "/", "http://x");
    const json = (v: unknown) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(v));
    };
    if (url.pathname === "/hub/_door") return json({ home: { id: made.city, members: 4 } });
    const since = Number(url.searchParams.get("since") ?? 0);
    if (url.pathname === `/hub/polis:${made.city.slice(0, 16)}`) {
      if (since === 4 && !dropped) {
        dropped = true;
        req.socket.destroy();
        return;
      }
      return json(pages(withDid, since));
    }
    if (url.pathname === "/hub/ev:board") return json({ recs: [], n: 0, more: false });
    for (const ev of events) if (url.pathname.startsWith("/hub/ev:")) return json(pages([ev], since));
    if (url.pathname === `/u/${someone.slice(0, 16)}/did.jsonl`) {
      res.writeHead(200);
      return res.end(log);
    }
    if (url.pathname === `/u/${someone.slice(0, 16)}/did-witness.json`) return json({ proofs: [] });
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server?.listen(0, "127.0.0.1", () => r()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  dir = mkdtempSync(join(tmpdir(), "pol-fetch-public-"));
  const out = join(dir, "KEEP");

  const counts = await fetchPublic({ origin: `http://127.0.0.1:${port}/`, out, pause: 0, retryMs: 1 });
  expect(dropped).toBe(true);
  expect([...methods]).toEqual(["GET"]);
  expect(counts).toMatchObject({
    lines: withDid.length + events.length,
    distinct: withDid.length,
    heldBack: 1 + events.length,
    members: 4,
    didLogs: 1,
  });
  expect(counts.byType["polis/sola"]).toBe(2);
  expect(JSON.stringify(counts)).not.toContain("builders");

  expect(readdirSync(out).filter((f) => f.endsWith(".jsonl"))).toContain(`polis%3A${made.city.slice(0, 16)}.jsonl`);
  const corpus = collect(readKeep(out));
  expect(corpus.records.size).toBe(recs.length);
  expect(corpus.refused).toHaveLength(1);
  expect(readDidFiles(out).logs).toHaveLength(1);
  expect(existsSync(join(out, "did", `${SCID}.witness.json`))).toBe(true);
  expect(readFileSync(join(out, "did", `${SCID}.log.jsonl`), "utf8")).toBe(log);
});

test("a site whose door names no city is refused, and nothing is written", async () => {
  server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((r) => server?.listen(0, "127.0.0.1", () => r()));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  dir = mkdtempSync(join(tmpdir(), "pol-fetch-public-"));
  await expect(fetchPublic({ origin: `http://127.0.0.1:${port}`, out: join(dir, "KEEP"), pause: 0 })).rejects.toThrow(/no city/);
  expect(existsSync(join(dir, "KEEP"))).toBe(false);
});
