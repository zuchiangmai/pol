import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

export type Format = "jpeg" | "png" | "webp";

export interface ShotRequest {
  url: string;
  width: number;
  height: number;
  /** The whole page, down to `fullMax` pixels, instead of the viewport. */
  full: boolean;
  fullMax: number;
  format: Format;
  /** 1 to 100, for jpeg and webp. */
  quality: number;
  /** The gate, `127.0.0.1:<port>`: the browser's only way out. */
  proxy: string;
  /** How long to wait for the page's load event before the picture is taken anyway. */
  loadMs: number;
  /** How long to wait after the load event, for late pictures and fonts. */
  settleMs: number;
  /** Aborted when the shot runs out of time: the browser is killed. */
  signal: AbortSignal;
}

interface Picture {
  bytes: Uint8Array;
  mime: string;
  width: number;
  height: number;
  url: string;
}

/** Who takes the picture. Throws ShotFailed when the page cannot be shown. */
export interface Browser {
  shoot(req: ShotRequest): Promise<Picture>;
}

/** The page could not be shown: it failed to load, answered an error, or the browser failed. */
export class ShotFailed extends Error {
  override name = "ShotFailed";
  /** The browser itself failed (did not start, stopped, gave nothing), not the page. */
  readonly broken: boolean;
  constructor(text: string, broken = false) {
    super(text);
    this.broken = broken;
  }
}

const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 pol-shot";

const MIME: Record<Format, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** The browser's command line for one shot. */
export function chromeArgs(opts: { profile: string; proxy: string; width: number; height: number; sandbox: boolean }): string[] {
  return [
    "--headless",
    "--remote-debugging-pipe",
    `--user-data-dir=${opts.profile}`,
    `--proxy-server=http://${opts.proxy}`,
    "--proxy-bypass-list=<-loopback>",
    "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
    "--disable-quic",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-component-extensions-with-background-pages",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-default-apps",
    "--disable-sync",
    "--disable-domain-reliability",
    "--disable-client-side-phishing-detection",
    "--disable-breakpad",
    "--no-pings",
    "--disable-dev-shm-usage",
    "--disable-features=HttpsUpgrades,Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,DialMediaRouteProvider",
    "--block-new-web-contents",
    "--password-store=basic",
    "--use-mock-keychain",
    "--mute-audio",
    "--hide-scrollbars",
    "--lang=zh-CN",
    "--accept-lang=zh-CN,zh,en",
    `--user-agent=${USER_AGENT}`,
    `--window-size=${opts.width},${opts.height}`,
    ...(opts.sandbox ? [] : ["--no-sandbox"]),
    "about:blank",
  ];
}

type Message = {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
  sessionId?: string;
};

class Pipe {
  private next = 1;
  private readonly waiting = new Map<number, { done: (r: Record<string, unknown>) => void; fail: (e: Error) => void }>();
  private readonly listeners = new Set<(m: Message) => void>();
  private readonly onClose = new Set<(e: Error) => void>();
  private readonly out: Writable;
  private buffer = "";
  private closed: Error | undefined;

  constructor(out: Writable, input: Readable) {
    this.out = out;
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => {
      this.buffer += chunk;
      for (let end = this.buffer.indexOf("\0"); end >= 0; end = this.buffer.indexOf("\0")) {
        const text = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 1);
        let m: Message;
        try {
          m = JSON.parse(text) as Message;
        } catch {
          continue;
        }
        this.take(m);
      }
      if (this.buffer.length > 64 * 1024 * 1024) this.close(new ShotFailed("the browser sent too much", true));
    });
    input.on("close", () => this.close(new ShotFailed("the browser closed", true)));
    out.on("error", () => this.close(new ShotFailed("the browser closed", true)));
  }

  private take(m: Message): void {
    if (m.id !== undefined) {
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      if (m.error) w.fail(new ShotFailed(`the browser said: ${m.error.message ?? "error"}`, true));
      else w.done(m.result ?? {});
      return;
    }
    for (const l of this.listeners) l(m);
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.next++;
    return new Promise((done, fail) => {
      this.waiting.set(id, { done, fail });
      this.out.write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  on(listener: (m: Message) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  once(test: (m: Message) => boolean): Promise<Message> {
    return new Promise((done, fail) => {
      if (this.closed) return fail(this.closed);
      const off = this.on((m) => {
        if (!test(m)) return;
        off();
        done(m);
      });
      const failNow = (e: Error) => {
        off();
        fail(e);
      };
      this.onClose.add(failNow);
    });
  }

  close(err: Error): void {
    if (this.closed) return;
    this.closed = err;
    for (const w of this.waiting.values()) w.fail(err);
    this.waiting.clear();
    for (const f of this.onClose) f(err);
    this.onClose.clear();
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    const t = setTimeout(done, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      done();
    });
  });

function kill(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

/** The command line of the start check (`tried`): about:blank printed and the browser gone, with no way out. */
export function triedArgs(opts: { profile: string; sandbox: boolean }): string[] {
  return [
    "--headless",
    `--user-data-dir=${opts.profile}`,
    "--proxy-server=http://127.0.0.1:9",
    "--proxy-bypass-list=<-loopback>",
    "--host-resolver-rules=MAP * ~NOTFOUND",
    "--no-first-run",
    "--disable-extensions",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-breakpad",
    "--disable-dev-shm-usage",
    ...(opts.sandbox ? [] : ["--no-sandbox"]),
    "--dump-dom",
    "about:blank",
  ];
}

/**
 * Starts the browser at `path` once, as a shot starts it (its sandbox as the row says, the same bare environment),
 * and has it print about:blank: resolves when it did, rejects with a sentence that says why it did not (a library
 * missing, no user namespaces for the sandbox, not a browser) when it does not within `timeoutMs`.
 */
export async function tried(opts: { path: string; sandbox: boolean; timeoutMs: number }): Promise<void> {
  const profile = mkdtempSync(join(tmpdir(), "pol-shot-try-"));
  try {
    await new Promise<void>((done, fail) => {
      const child = spawn(opts.path, triedArgs({ profile, sandbox: opts.sandbox }), {
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
        env: { HOME: profile, TMPDIR: profile, LANG: "zh_CN.UTF-8", PATH: "/usr/bin:/bin" },
      });
      let out = "";
      let said = "";
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (s: string) => {
        out = (out + s).slice(-2000);
      });
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (s: string) => {
        said = (said + s).slice(-2000);
      });
      const last = (): string => said.trim().split("\n").pop() ?? "";
      const timer = setTimeout(() => {
        kill(child);
        fail(new Error(`the browser ${opts.path} did not answer within ${opts.timeoutMs} ms`));
      }, opts.timeoutMs);
      child.once("error", (e) => {
        clearTimeout(timer);
        fail(new Error(`the browser ${opts.path} did not start: ${e.message}`));
      });
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        kill(child);
        if (code === 0 && /<html/i.test(out)) return done();
        const why = last() || (signal ? `killed by ${signal}` : `exit status ${code}`);
        fail(new Error(`the browser ${opts.path} did not start${opts.sandbox ? " with its sandbox" : ""}: ${why}`));
      });
    });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

/** A Browser that starts `path` for each shot. */
export function chrome(opts: { path: string; sandbox: boolean }): Browser {
  return {
    async shoot(req) {
      const profile = mkdtempSync(join(tmpdir(), "pol-shot-"));
      const child = spawn(
        opts.path,
        chromeArgs({ profile, proxy: req.proxy, width: req.width, height: req.height, sandbox: opts.sandbox }),
        {
          stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
          detached: true,
          env: { HOME: profile, TMPDIR: profile, LANG: "zh_CN.UTF-8", PATH: "/usr/bin:/bin" },
        },
      );
      let said = "";
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (s: string) => {
        said = (said + s).slice(-2000);
      });
      const pipe = new Pipe(child.stdio[3] as Writable, child.stdio[4] as Readable);
      const exited = new Promise<void>((done) => child.once("exit", () => done()));
      child.once("error", (e) => pipe.close(new ShotFailed(`the browser did not start: ${e.message}`, true)));
      child.once("exit", () => pipe.close(new ShotFailed(`the browser stopped${said ? `: ${said.trim().split("\n").pop()}` : ""}`, true)));
      const abort = () => {
        pipe.close(new ShotFailed("too slow"));
        kill(child);
      };
      if (req.signal.aborted) abort();
      req.signal.addEventListener("abort", abort);
      try {
        return await take(pipe, req);
      } finally {
        req.signal.removeEventListener("abort", abort);
        await pipe.send("Browser.close").catch(() => undefined);
        kill(child);
        await Promise.race([exited, new Promise((r) => setTimeout(r, 2_000))]);
        rmSync(profile, { recursive: true, force: true });
      }
    },
  };
}

async function take(pipe: Pipe, req: ShotRequest): Promise<Picture> {
  await pipe.send("Browser.setDownloadBehavior", { behavior: "deny" });
  const { browserContextId } = await pipe.send("Target.createBrowserContext", { disposeOnDetach: true });
  const { targetId } = await pipe.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId } = (await pipe.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
  const on = (method: string, params: Record<string, unknown> = {}) => pipe.send(method, params, sessionId);

  let status = 0;
  let mainFrame = "";
  pipe.on((m) => {
    if (m.sessionId !== sessionId) return;
    if (m.method === "Page.javascriptDialogOpening") void on("Page.handleJavaScriptDialog", { accept: false }).catch(() => undefined);
    if (m.method === "Network.responseReceived") {
      const p = m.params as { type?: string; frameId?: string; response?: { status?: number } };
      if (p.type === "Document" && p.frameId === mainFrame) status = p.response?.status ?? 0;
    }
  });
  await on("Page.enable");
  await on("Network.enable", { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });
  await on("Emulation.setDeviceMetricsOverride", { width: req.width, height: req.height, deviceScaleFactor: 1, mobile: false });
  const frames = (await on("Page.getFrameTree")) as { frameTree?: { frame?: { id?: string } } };
  mainFrame = frames.frameTree?.frame?.id ?? "";

  const loaded = pipe.once((m) => m.sessionId === sessionId && m.method === "Page.loadEventFired");
  loaded.catch(() => undefined);
  const nav = (await on("Page.navigate", { url: req.url })) as { errorText?: string };
  if (nav.errorText) throw new ShotFailed(`the page did not load: ${nav.errorText}`);
  await Promise.race([loaded, sleep(req.loadMs, req.signal)]);
  if (req.signal.aborted) throw new ShotFailed("too slow");
  if (status >= 400) throw new ShotFailed(`the page answered ${status}`);
  await sleep(req.settleMs, req.signal);
  if (req.signal.aborted) throw new ShotFailed("too slow");

  const history = (await on("Page.getNavigationHistory")) as { currentIndex?: number; entries?: { url?: string }[] };
  const url = history.entries?.[history.currentIndex ?? -1]?.url ?? req.url;
  if (!/^https?:\/\//i.test(url)) throw new ShotFailed("the page did not load");

  let height = req.height;
  const shot: Record<string, unknown> = { format: req.format, fromSurface: true };
  if (req.format !== "png") shot.quality = req.quality;
  if (req.full) {
    const metrics = (await on("Page.getLayoutMetrics")) as { cssContentSize?: { height?: number } };
    height = Math.max(1, Math.min(req.fullMax, Math.ceil(metrics.cssContentSize?.height ?? req.height)));
    shot.clip = { x: 0, y: 0, width: req.width, height, scale: 1 };
    shot.captureBeyondViewport = true;
  }
  const { data } = (await on("Page.captureScreenshot", shot)) as { data?: string };
  if (typeof data !== "string" || data === "") throw new ShotFailed("the browser gave no picture", true);
  return { bytes: new Uint8Array(Buffer.from(data, "base64")), mime: MIME[req.format], width: req.width, height, url };
}
