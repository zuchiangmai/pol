// shot: the gate that confines a shot's browser, and the provider's refusals,
// limits, cache and kept pictures. The browser here is a fake that walks a
// page through the gate as a browser would (the page, its redirects, its
// pictures), so every refusal is proved where it is made: in the gate. Names
// resolve through a fake resolver to public or private addresses, and every
// connection to a private one lands on a server that counts it; it must count
// none. One test drives a real browser, only when POL_SHOT_BROWSER names one.

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, request, type Server, type ServerResponse } from "node:http";
import { connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blobPath, blobSize, madeBlobs, Storage, SvcFailure } from "@pol/host";
import type { Who } from "@pol/svc-kit";
import { Config, checkBrowser, checkStarts, type ShotOptions, type ShotStore, shotProvider } from "@pol/svc-shot";
import { Cid, RAW, type ValueMap } from "@pol/zu";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { type Browser, chrome, chromeArgs, ShotFailed, type ShotRequest, triedArgs } from "../src/shot-chrome.ts";
import { type Address, checkedAddress, openGate } from "../src/shot-gate.ts";

const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const CITY = "did:zu:cccccccccccccccccccccccc";

const PUBLIC = "198.51.101.7";
const PRIVATE = "10.0.0.7";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = (n: number) => {
  const b = new Uint8Array(n);
  b.set([0xff, 0xd8, 0xff]);
  return b;
};

const config = (over: Partial<Config> = {}): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};
const words = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof SvcFailure ? e.word : String(e)),
  );

// ------------------------------------------------------------ the fake internet

let pub: Server;
let priv: Server;
let pubPort = 0;
let privPort = 0;
/** Requests that reached the private server: must stay empty. */
const reachedPrivate: string[] = [];

const PAGE = `<!doctype html><title>pub</title>
<img src="/ok.png"><img src="http://priv.test/secret.png"><img src="http://127.0.0.1/admin">
<img src="http://169.254.169.254/latest/meta-data/"><img src="http://[::1]/x"><img src="file:///etc/passwd">`;

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<[Server, number]> {
  const server = createServer(handler);
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () => {
      const a = server.address();
      done([server, typeof a === "object" && a ? a.port : 0]);
    }),
  );
}

beforeAll(async () => {
  [pub, pubPort] = await listen((req, res) => {
    const path = req.url ?? "/";
    if (path === "/redir") {
      res.writeHead(302, { location: "http://priv.test/inside" });
      res.end();
    } else if (path === "/redir-ip") {
      res.writeHead(301, { location: "http://192.168.1.1/" });
      res.end();
    } else if (path === "/huge") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("x".repeat(2 * 1024 * 1024));
    } else if (path === "/missing") {
      res.writeHead(404, { "content-type": "text/html" });
      res.end("no");
    } else if (path.endsWith(".png")) {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(Buffer.from(PNG));
    } else {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(PAGE);
    }
  });
  [priv, privPort] = await listen((req, res) => {
    reachedPrivate.push(req.url ?? "");
    res.end("inside");
  });
});

afterAll(async () => {
  await new Promise((r) => pub.close(r));
  await new Promise((r) => priv.close(r));
});

const NAMES: Record<string, string[]> = {
  "pub.test": [PUBLIC],
  "priv.test": [PRIVATE],
  "mixed.test": [PUBLIC, PRIVATE],
  "meta.test": ["169.254.169.254"],
  "v6.test": ["fd00::1"],
};
const resolve = async (host: string): Promise<Address[]> => {
  const found = NAMES[host];
  if (!found) throw new Error("ENOTFOUND");
  return found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
};
/** Where a connection to an address lands: the public one on the public server, any other on the private one. */
const connected: string[] = [];
const connect = (address: string) => {
  connected.push(address);
  return netConnect({ host: "127.0.0.1", port: address === PUBLIC ? pubPort : privPort });
};
const net = { resolve, connect };

/** A GET through the gate, as a browser sends one to its proxy: the absolute URL as the target. */
function viaGate(proxy: string, url: string): Promise<{ status: number; location?: string; type: string; body: Buffer }> {
  const [host, port] = proxy.split(":");
  return new Promise((done, fail) => {
    const req = request({ host, port: Number(port), path: url, headers: { host: new URL(url).host } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () =>
        done({
          status: res.statusCode ?? 0,
          ...(res.headers.location ? { location: res.headers.location } : {}),
          type: String(res.headers["content-type"] ?? ""),
          body: Buffer.concat(chunks),
        }),
      );
      res.on("error", fail);
    });
    req.on("error", fail);
    req.end();
  });
}

/** A fake browser: loads the page through the gate, follows its redirects, loads its pictures, and answers a PNG. */
const walker: Browser = {
  async shoot(req: ShotRequest) {
    let url = req.url;
    for (let hop = 0; ; hop++) {
      if (hop > 5) throw new ShotFailed("too many redirects");
      const got = await viaGate(req.proxy, url).catch(() => undefined);
      if (!got) throw new ShotFailed("the page did not load: net::ERR_EMPTY_RESPONSE");
      if (got.location) {
        url = new URL(got.location, url).toString();
        continue;
      }
      if (got.status >= 400) throw new ShotFailed(`the page answered ${got.status}`);
      for (const m of got.body.toString().matchAll(/src="([^"]+)"/g)) {
        const sub = new URL(m[1] ?? "", url);
        // A browser does not let an http page load file: at all; the rest ask the gate.
        if (sub.protocol === "http:" || sub.protocol === "https:") await viaGate(req.proxy, sub.toString()).catch(() => undefined);
      }
      return { bytes: PNG, mime: "image/png", width: req.width, height: req.height, url };
    }
  },
};

const memoryStore = (): ShotStore & { held: Map<string, number> } => {
  const held = new Map<string, number>();
  return {
    held,
    put(bytes, at) {
      const cid = Cid.of(RAW, bytes);
      held.set(cid.toString(), at);
      return cid;
    },
    has: (cid) => held.has(cid.toString()),
    sweep(before) {
      for (const [k, at] of held) if (at < before) held.delete(k);
    },
  };
};

const is = (asker: string | undefined, who: Who) => who === "anyone" || asker === ANA || asker === BEN;

function make(over: Partial<ShotOptions> = {}, conf: Partial<Config> = {}) {
  const store = memoryStore();
  const p = shotProvider({ config: config(conf), browser: walker, store, is, net, ...over });
  const as = (asker: string) => ({ asker, to: CITY });
  const start = async (input: ValueMap, asker = ANA) => (await p.call("start", input, as(asker))) as { job: string };
  const get = (job: string, asker = ANA) => p.call("get", { job }, as(asker));
  /** Starts, waits for the work, answers get. */
  const run = async (input: ValueMap, asker = ANA) => {
    const { job } = await start(input, asker);
    await p.idle();
    return get(job, asker);
  };
  return { p, store, start, get, run };
}

// ------------------------------------------------------------ config and the browser path

test("the row's config: defaults, and a wrong format or an unknown field fails at load", () => {
  const c = config();
  expect(c).toMatchObject({ browser: "", sandbox: true, who: "resident", running: 2, width: 1280, height: 800, format: "jpeg" });
  expect(() => config({ format: "gif" as never })).toThrow(/jpeg, png, webp/);
  expect(() => config({ unknown: 1 } as never)).toThrow(/unknown field/);
  expect(() => config({ timeoutMs: 500 })).toThrow(/integer/);
});

test("the browser must be an executable file: missing, empty or not executable fails at load", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-shot-bin-"));
  try {
    expect(() => checkBrowser("")).toThrow(/set browser/);
    expect(() => checkBrowser(join(dir, "none"))).toThrow(/missing or not executable/);
    const plain = join(dir, "plain");
    writeFileSync(plain, "");
    chmodSync(plain, 0o644);
    expect(() => checkBrowser(plain)).toThrow(/missing or not executable/);
    expect(() => checkBrowser(dir)).toThrow(/not a file/);
    expect(checkBrowser(process.execPath)).toBe(process.execPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the row starts only with a browser that starts: about:blank printed, its sandbox as the row says", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-shot-try-"));
  // Stand-ins for a browser: one that prints the page only without its sandbox (a machine with no user
  // namespaces), one that prints nothing, one that never ends.
  const script = (name: string, body: string): string => {
    const path = join(dir, name);
    writeFileSync(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const nosandbox = script(
    "nosandbox",
    'case " $* " in *" --no-sandbox "*) echo "<html><head></head><body></body></html>" ;; *) echo "No usable sandbox!" >&2; exit 1 ;; esac',
  );
  const silent = script("silent", "exit 0");
  const stuck = script("stuck", "exec sleep 30");
  try {
    await expect(checkStarts({ browser: join(dir, "none"), sandbox: true })).rejects.toThrow(/missing or not executable/);
    await expect(checkStarts({ browser: nosandbox, sandbox: true })).rejects.toThrow(
      /did not start with its sandbox: No usable sandbox!.*user namespaces.*sandbox to false/,
    );
    await expect(checkStarts({ browser: nosandbox, sandbox: false })).resolves.toBe(nosandbox);
    await expect(checkStarts({ browser: silent, sandbox: false })).rejects.toThrow(/did not start: exit status 0/);
    // Node is executable, and no browser.
    await expect(checkStarts({ browser: process.execPath, sandbox: false })).rejects.toThrow(/did not start/);
    const t0 = Date.now();
    await expect(checkStarts({ browser: stuck, sandbox: false }, 500)).rejects.toThrow(/did not answer within 500 ms/);
    expect(Date.now() - t0).toBeLessThan(5_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the start check goes nowhere: no proxy that answers, no name resolved, the sandbox as the row says", () => {
  const args = triedArgs({ profile: "/tmp/p", sandbox: true });
  expect(args).toContain("--proxy-server=http://127.0.0.1:9");
  expect(args).toContain("--host-resolver-rules=MAP * ~NOTFOUND");
  expect(args.slice(-2)).toEqual(["--dump-dom", "about:blank"]);
  expect(args).not.toContain("--no-sandbox");
  expect(triedArgs({ profile: "/tmp/p", sandbox: false })).toContain("--no-sandbox");
});

test("the browser's only way out is the gate: proxy, no loopback bypass, no own resolving, no QUIC, the sandbox on", () => {
  const args = chromeArgs({ profile: "/tmp/p", proxy: "127.0.0.1:5555", width: 800, height: 600, sandbox: true });
  expect(args).toContain("--proxy-server=http://127.0.0.1:5555");
  expect(args).toContain("--proxy-bypass-list=<-loopback>");
  expect(args).toContain("--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1");
  expect(args).toContain("--disable-quic");
  expect(args).toContain("--user-data-dir=/tmp/p");
  expect(args).not.toContain("--no-sandbox");
  expect(chromeArgs({ profile: "/tmp/p", proxy: "127.0.0.1:1", width: 1, height: 1, sandbox: false })).toContain("--no-sandbox");
});

// ------------------------------------------------------------ the gate

test("the gate: only ports 80 and 443, every address public, the checked address is the one connected", async () => {
  await expect(checkedAddress("pub.test", 80, resolve)).resolves.toEqual({ address: PUBLIC, family: 4 });
  for (const [host, port] of [
    ["pub.test", 8080],
    ["pub.test", 22],
    ["priv.test", 80],
    ["mixed.test", 443],
    ["meta.test", 80],
    ["v6.test", 443],
    ["127.0.0.1", 80],
    ["[::1]", 443],
    ["0.0.0.0", 80],
  ] as const)
    await expect(checkedAddress(host, port, resolve), `${host}:${port}`).rejects.toMatchObject({ word: "blocked" });
  await expect(checkedAddress("nx.test", 80, resolve)).rejects.toMatchObject({ word: "unreachable" });
});

test("the gate refuses a CONNECT to a private address or another port, and tunnels one to a public address", async () => {
  const gate = await openGate({ maxBytes: 1024 * 1024, ...net });
  const tunnel = (target: string) =>
    new Promise<string>((done) => {
      const [host, port] = gate.proxy.split(":");
      const s = netConnect({ host, port: Number(port) }, () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
      let said = "";
      s.on("data", (c: Buffer) => {
        said += c.toString();
        if (said.includes("\r\n\r\n")) {
          s.destroy();
          done(said.split("\r\n")[0] ?? "");
        }
      });
      s.on("close", () => done(said === "" ? "closed" : (said.split("\r\n")[0] ?? "")));
      s.on("error", () => done("closed"));
    });
  try {
    expect(await tunnel("priv.test:443")).toBe("closed");
    expect(await tunnel("10.0.0.1:443")).toBe("closed");
    expect(await tunnel("[::1]:443")).toBe("closed");
    expect(await tunnel("pub.test:22")).toBe("closed");
    expect(await tunnel("pub.test:443")).toBe("HTTP/1.1 200 Connection Established");
    expect(gate.refused).toEqual(["priv.test", "10.0.0.1", "::1", "pub.test"]);
    expect(reachedPrivate).toEqual([]);
  } finally {
    await gate.close();
  }
});

test("the gate resolves every request again and connects to what it checked: a name that turns private is refused", async () => {
  let calls = 0;
  const rebinding = async (): Promise<Address[]> => [{ address: calls++ === 0 ? PUBLIC : PRIVATE, family: 4 }];
  const before = connected.length;
  const gate = await openGate({ maxBytes: 1024 * 1024, resolve: rebinding, connect });
  try {
    expect((await viaGate(gate.proxy, "http://rebind.test/ok.png")).status).toBe(200);
    await expect(viaGate(gate.proxy, "http://rebind.test/ok.png")).rejects.toThrow();
    expect(connected.slice(before)).toEqual([PUBLIC]);
    expect(reachedPrivate).toEqual([]);
  } finally {
    await gate.close();
  }
});

// ------------------------------------------------------------ the provider's refusals, through the executing path

test("a private address, a name that resolves to one, another port or a non-http scheme is refused at start", async () => {
  const { start } = make();
  for (const url of [
    "http://10.0.0.1/",
    "http://127.0.0.1/",
    "http://[::1]/",
    "http://169.254.169.254/latest/meta-data/",
    "http://priv.test/",
    "http://mixed.test/",
    "http://meta.test/",
    "http://pub.test:8080/",
  ])
    expect(await words(start({ url })), url).toBe("blocked");
  expect(await words(start({ url: "http://nx.test/" }))).toBe("unreachable");
  for (const url of ["file:///etc/passwd", "ftp://pub.test/", "javascript:alert(1)", "data:text/html,x", "chrome://version", "pub.test"])
    expect(await words(start({ url })), url).toBe("bad");
  expect(await words(start({ url: "http://pub.test/", width: 10 }))).toBe("bad");
  expect(await words(start({ url: "http://pub.test/", height: 99_999 }))).toBe("bad");
  expect(reachedPrivate).toEqual([]);
});

test("a page that redirects to a private address fails as blocked, and nothing reaches it", async () => {
  const { run } = make();
  expect(await run({ url: "http://pub.test/redir" })).toMatchObject({ done: true, err: "blocked" });
  expect(await run({ url: "http://pub.test/redir-ip" }, BEN)).toMatchObject({ done: true, err: "blocked" });
  expect(reachedPrivate).toEqual([]);
});

test("a page whose pictures are on private addresses is taken without them: the gate refuses each", async () => {
  const { run, store } = make();
  const got = await run({ url: "http://pub.test/" });
  expect(got).toMatchObject({ done: true, mime: "image/png", size: PNG.length, width: 1280, height: 800, url: "http://pub.test/" });
  expect((got.ref as Cid).toString()).toBe(Cid.of(RAW, PNG).toString());
  expect(store.held.has((got.ref as Cid).toString())).toBe(true);
  expect(reachedPrivate).toEqual([]);
});

test("a page that answers 404 fails as unreachable", async () => {
  const { run } = make();
  expect(await run({ url: "http://pub.test/missing" })).toMatchObject({ done: true, err: "unreachable", failed: "the page answered 404" });
});

test("a picture larger than maxBytes, or a page that loads more than netBytes, fails as big", async () => {
  const large: Browser = {
    shoot: async (r) => ({ bytes: JPEG(20 * 1024), mime: "image/jpeg", width: r.width, height: r.height, url: r.url }),
  };
  expect(await make({ browser: large }, { maxBytes: 16 * 1024 }).run({ url: "http://pub.test/" })).toMatchObject({ err: "big" });
  expect(await make({}, { netBytes: 1024 * 1024 }).run({ url: "http://pub.test/huge" })).toMatchObject({ err: "big" });
  const notPicture: Browser = {
    shoot: async (r) => ({ bytes: new Uint8Array([1, 2, 3]), mime: "image/png", width: 1, height: 1, url: r.url }),
  };
  expect(await make({ browser: notPicture }).run({ url: "http://pub.test/" })).toMatchObject({ err: "broken" });
});

test("a shot that takes longer than timeoutMs is aborted: the browser is told to stop and the job fails as slow", async () => {
  let aborted = false;
  const hangs: Browser = {
    shoot: (r) =>
      new Promise((_, fail) =>
        r.signal.addEventListener("abort", () => {
          aborted = true;
          fail(new ShotFailed("too slow"));
        }),
      ),
  };
  const { run } = make({ browser: hangs }, { timeoutMs: 2_000 });
  expect(await run({ url: "http://pub.test/" })).toMatchObject({ done: true, err: "slow" });
  expect(aborted).toBe(true);
});

test("a browser that fails itself is `broken`, and the host's log hears why", async () => {
  const said: string[] = [];
  const missing = chrome({ path: join(tmpdir(), "pol-shot-no-such-browser"), sandbox: true });
  const got = await make({ browser: missing, log: (t) => said.push(t) }).run({ url: "http://pub.test/" });
  expect(got).toMatchObject({ done: true, err: "broken" });
  expect(said[0]).toMatch(/the browser failed: the browser did not start/);
});

// ------------------------------------------------------------ limits, cache, jobs

test("one at a time for each person, `running` in all, per-minute allowance; a cached URL takes none", async () => {
  let release: () => void = () => {};
  let shots = 0;
  const held: Browser = {
    shoot: (r) =>
      new Promise((done) => {
        shots++;
        release = () => done({ bytes: PNG, mime: "image/png", width: r.width, height: r.height, url: r.url });
      }),
  };
  const { p, start, get, run } = make({ browser: held }, { running: 1, perMinute: 2 });
  const { job } = await start({ url: "http://pub.test/a" });
  while (shots < 1) await new Promise((r) => setTimeout(r, 5));
  expect(await words(start({ url: "http://pub.test/b" }))).toBe("busy");
  expect(await words(start({ url: "http://pub.test/b" }, BEN))).toBe("busy");
  expect(await get(job)).toEqual({ done: false });
  expect(await words(get(job, BEN))).toBe("gone");
  release();
  await p.idle();
  expect(await get(job)).toMatchObject({ done: true, mime: "image/png" });
  // The same URL and size again: from the cache, done at once, no allowance taken.
  for (let i = 0; i < 3; i++) {
    const again = await start({ url: "http://pub.test/a" });
    expect(await get(again.job)).toMatchObject({ done: true, mime: "image/png" });
  }
  const other = run({ url: "http://pub.test/c" });
  while (shots < 2) await new Promise((r) => setTimeout(r, 5));
  release();
  await other;
  expect(await words(start({ url: "http://pub.test/d" }))).toBe("full");
});

test("residents by default: the provider allows only whom `who` names", () => {
  const { p } = make();
  expect(p.allows?.(ANA)).toBe(true);
  expect(p.allows?.(undefined)).toBe(false);
  expect(make({}, { who: "anyone" }).p.allows?.(undefined)).toBe(true);
});

test("pictures are blobs the host holds; one no record refers to is discarded after keepMs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-shot-store-"));
  const storage = new Storage(dir);
  try {
    const store = madeBlobs(storage, "shot");
    const cid = store.put(PNG, Date.now());
    expect(blobSize(dir, cid)).toBe(PNG.length);
    expect(store.has(cid)).toBe(true);
    expect(store.put(PNG, Date.now()).equals(cid)).toBe(true);
    store.sweep(Date.now() - 60_000);
    expect(store.has(cid)).toBe(true);
    store.sweep(Date.now() + 60_000);
    expect(store.has(cid)).toBe(false);
  } finally {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ------------------------------------------------------------ a real browser, when one is named

const BROWSER = process.env.POL_SHOT_BROWSER;

describe.skipIf(!BROWSER)("a real browser (POL_SHOT_BROWSER)", () => {
  const real = () => chrome({ path: BROWSER as string, sandbox: process.env.POL_SHOT_NO_SANDBOX !== "1" });

  test("takes a page through the gate; its private pictures, fetches and redirects reach nothing", { timeout: 60_000 }, async () => {
    const page = `<!doctype html><body style="background:#19473f"><h1 style="color:white">pub</h1>
<img src="http://priv.test/a.png"><img src="http://127.0.0.1:${privPort}/b"><img src="http://localhost:${privPort}/c">
<img src="http://10.0.0.7/d"><iframe src="http://169.254.169.254/e"></iframe>
<script>fetch("http://127.0.0.1:${privPort}/f").catch(()=>{});new WebSocket("ws://priv.test/g");alert("x")</script></body>`;
    const [server, port] = await listen((req, res) => {
      if (req.url === "/redir") {
        res.writeHead(302, { location: `http://127.0.0.1:${privPort}/h` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(page);
    });
    const refused: string[] = [];
    const dir = mkdtempSync(join(tmpdir(), "pol-shot-real-"));
    const storage = new Storage(dir);
    const realNet = {
      resolve,
      onRefused: (host: string) => refused.push(host),
      connect: (address: string) => {
        connected.push(address);
        return netConnect({ host: "127.0.0.1", port: address === PUBLIC ? port : privPort });
      },
    };
    try {
      const { run } = make({ browser: real(), net: realNet, store: madeBlobs(storage, "shot") }, { timeoutMs: 30_000, settleMs: 500 });
      const got = await run({ url: "http://pub.test/", width: 800, height: 600 });
      if (process.env.POL_SHOT_OUT) writeFileSync(process.env.POL_SHOT_OUT, readFileSync(blobPath(dir, got.ref as Cid)));
      expect(got).toMatchObject({ done: true, mime: "image/jpeg", width: 800, height: 600, url: "http://pub.test/" });
      expect(Number(got.size)).toBeGreaterThan(1000);
      const full = await run({ url: "http://pub.test/", width: 800, height: 600, full: true }, BEN);
      expect(full).toMatchObject({ done: true });
      expect(await run({ url: "http://pub.test/redir" })).toMatchObject({ done: true, err: "blocked" });
      expect(reachedPrivate).toEqual([]);
      // The browser asked the gate for each of them, and was refused.
      for (const host of ["priv.test", "127.0.0.1", "localhost", "10.0.0.7", "169.254.169.254"]) expect(refused, host).toContain(host);
    } finally {
      storage.close();
      rmSync(dir, { recursive: true, force: true });
      await new Promise((r) => server.close(r));
    }
  });
});
