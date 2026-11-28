import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createTcpServer } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { Layer } from "@pol/boot";
import { createServer as createViteServer, type ViteDevServer } from "vite";

/** CLI options controlling `scripts/fuzz-ui.ts` and the underlying `bombadil browser test` invocation. */
export interface FuzzUiOptions {
  readonly url: string | undefined;
  readonly timeLimit: string;
  readonly specFile: string;
  readonly headless: boolean;
  readonly exitOnViolation: boolean;
  readonly outputPath: string | undefined;
  readonly extraArgs: readonly string[];
}

/** Loopback ports bound by an ephemeral `pol --profile dev` + Vite fuzzing session. */
export interface DevFuzzPorts {
  readonly hostPort: number;
  readonly dirPort: number;
  readonly webPort: number;
}

/** Parse `fuzz:ui` CLI flags and environment overrides into normalized `FuzzUiOptions`. */
export function parseFuzzUiArgs(argv: readonly string[], envUrl?: string): FuzzUiOptions {
  let url = envUrl && envUrl.trim().length > 0 ? envUrl.trim() : undefined;
  let timeLimit = "30s";
  let specFile = "scripts/bombadil-ui.ts";
  let headless = true;
  let exitOnViolation = true;
  let outputPath: string | undefined;
  const extraArgs: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg === "--") {
      extraArgs.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "--url" && argv[i + 1]) {
      url = argv[i + 1];
      i += 1;
    } else if (arg === "--time-limit" && argv[i + 1]) {
      timeLimit = argv[i + 1] ?? timeLimit;
      i += 1;
    } else if (arg === "--spec" && argv[i + 1]) {
      specFile = argv[i + 1] ?? specFile;
      i += 1;
    } else if (arg === "--output-path" && argv[i + 1]) {
      outputPath = argv[i + 1];
      i += 1;
    } else if (arg === "--headed") {
      headless = false;
    } else if (arg === "--headless") {
      headless = true;
    } else if (arg === "--keep-going") {
      exitOnViolation = false;
    } else if (arg === "--exit-on-violation") {
      exitOnViolation = true;
    } else {
      extraArgs.push(arg);
    }
  }

  return { url, timeLimit, specFile, headless, exitOnViolation, outputPath, extraArgs };
}

/** Build an isolated `--patch` layer redirecting `dev` profile ports and storage into `dataDir`. */
export function buildDevPatchLayer(dataDir: string, ports: DevFuzzPorts): Layer {
  const dirUrl = `http://127.0.0.1:${ports.dirPort}`;
  const webOrigin = `http://localhost:${ports.webPort}`;
  return {
    source: "pol-fuzz-ui",
    patches: [
      { op: "config", id: "http", config: { port: ports.hostPort, hostname: "127.0.0.1" } },
      {
        op: "config",
        id: "devdir",
        config: { port: ports.dirPort, hostname: "127.0.0.1", file: join(dataDir, "directory.jsonl") },
      },
      { op: "config", id: "did", config: { data: dataDir, directory: dirUrl, dev: true } },
      { op: "config", id: "records", config: { data: dataDir } },
      { op: "config", id: "auth", config: { loginPage: `${webOrigin}/login` } },
      {
        op: "config",
        id: "cities",
        config: { keyFile: join(dataDir, "city.json"), create: true, endpoint: webOrigin, admit: "open" },
      },
    ],
  };
}

/** Assemble the `bombadil browser test` CLI argument vector for `origin` and `options`. */
export function buildBombadilArgs(rootDir: string, origin: string, options: FuzzUiOptions): string[] {
  const args = ["browser", "test"];
  if (options.headless) args.push("--headless");
  if (options.exitOnViolation) args.push("--exit-on-violation");
  args.push("--time-limit", options.timeLimit);
  if (options.outputPath) {
    args.push("--output-path", options.outputPath, "--output-path-overwrite");
  }
  args.push(...options.extraArgs);
  const resolvedSpec = isAbsolute(options.specFile) ? options.specFile : resolve(rootDir, options.specFile);
  args.push(origin, resolvedSpec);
  return args;
}

function tryBindPort(port: number, host: string): Promise<number | null> {
  return new Promise((resolvePort) => {
    const srv = createTcpServer();
    srv.unref();
    srv.once("error", () => resolvePort(null));
    srv.listen(port, host, () => {
      const addr = srv.address();
      const bound = typeof addr === "object" && addr !== null ? addr.port : null;
      srv.close(() => resolvePort(bound));
    });
  });
}

async function isLocalhostPortFree(port: number): Promise<boolean> {
  const v4 = await tryBindPort(port, "127.0.0.1");
  if (v4 === null) return false;
  const v6 = await tryBindPort(port, "::1");
  return v6 !== null;
}

async function reserveLoopbackPort(preferred: number, checkIpv6: boolean, taken: ReadonlySet<number>): Promise<number> {
  if (!taken.has(preferred)) {
    const ok = checkIpv6 ? await isLocalhostPortFree(preferred) : (await tryBindPort(preferred, "127.0.0.1")) !== null;
    if (ok) return preferred;
  }
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = await tryBindPort(0, "127.0.0.1");
    if (candidate === null || taken.has(candidate)) continue;
    if (!checkIpv6 || (await isLocalhostPortFree(candidate))) return candidate;
  }
  throw new Error(`Unable to reserve a free loopback port (preferred ${preferred})`);
}

async function reserveFuzzPorts(): Promise<DevFuzzPorts> {
  const taken = new Set<number>();
  const hostPort = await reserveLoopbackPort(4100, false, taken);
  taken.add(hostPort);
  const dirPort = await reserveLoopbackPort(4101, false, taken);
  taken.add(dirPort);
  const webPort = await reserveLoopbackPort(4102, true, taken);
  return { hostPort, dirPort, webPort };
}

function runChild(cmd: string, args: readonly string[], cwd: string): Promise<number> {
  return new Promise((resolveExit, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: "inherit" });
    const forwardSigint = (): void => {
      child.kill("SIGINT");
    };
    const forwardSigterm = (): void => {
      child.kill("SIGTERM");
    };
    process.on("SIGINT", forwardSigint);
    process.on("SIGTERM", forwardSigterm);
    child.once("error", (err) => {
      process.off("SIGINT", forwardSigint);
      process.off("SIGTERM", forwardSigterm);
      reject(err);
    });
    child.once("exit", (code, signal) => {
      process.off("SIGINT", forwardSigint);
      process.off("SIGTERM", forwardSigterm);
      resolveExit(code ?? (signal ? 130 : 1));
    });
  });
}

async function ensureMarketBuilt(rootDir: string): Promise<void> {
  const marketIndex = join(rootDir, "apps/web/public/market/index.json");
  if (statSync(marketIndex, { throwIfNoEntry: false })?.isFile()) return;
  const code = await runChild(process.execPath, [join(rootDir, "scripts/build-market.ts")], rootDir);
  if (code !== 0) throw new Error(`scripts/build-market.ts exited with code ${code}`);
}

async function waitForPolCity(hostOrigin: string, hostProc: ChildProcess, timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hostProc.exitCode !== null) {
      throw new Error(`pol dev host exited prematurely with code ${hostProc.exitCode}`);
    }
    try {
      const res = await fetch(`${hostOrigin}/.well-known/pol-city`);
      if (res.ok) {
        const body = (await res.json()) as { did?: unknown };
        if (typeof body.did === "string" && body.did.length > 0) return body.did;
      }
    } catch {
      await new Promise<void>((r) => setTimeout(r, 150));
      continue;
    }
    await new Promise<void>((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${hostOrigin}/.well-known/pol-city`);
}

async function stopChildProcess(proc: ChildProcess | undefined): Promise<void> {
  if (!proc || proc.exitCode !== null) return;
  await new Promise<void>((resolveDone) => {
    const timer = setTimeout(() => {
      if (proc.exitCode === null) proc.kill("SIGKILL");
    }, 3_000);
    timer.unref();
    proc.once("exit", () => {
      clearTimeout(timer);
      resolveDone();
    });
    proc.kill("SIGTERM");
  });
}

async function main(): Promise<number> {
  const rootDir = resolve(import.meta.dirname, "..");
  const options = parseFuzzUiArgs(process.argv.slice(2), process.env.POL_FUZZ_URL);
  const bombadilBin = join(rootDir, "node_modules", ".bin", process.platform === "win32" ? "bombadil.cmd" : "bombadil");

  if (options.url) {
    return runChild(bombadilBin, buildBombadilArgs(rootDir, options.url, options), rootDir);
  }

  await ensureMarketBuilt(rootDir);
  const ports = await reserveFuzzPorts();
  const tempDir = mkdtempSync(join(tmpdir(), "pol-fuzz-ui-"));
  const patchPath = join(tempDir, "patch.json");
  writeFileSync(patchPath, `${JSON.stringify(buildDevPatchLayer(tempDir, ports), null, 2)}\n`);

  const hostOrigin = `http://127.0.0.1:${ports.hostPort}`;
  const dirOrigin = `http://127.0.0.1:${ports.dirPort}`;
  const webOrigin = `http://localhost:${ports.webPort}`;

  let hostProc: ChildProcess | undefined;
  let viteServer: ViteDevServer | undefined;
  try {
    hostProc = spawn(process.execPath, [join(rootDir, "apps/cli/src/main.ts"), "--profile", "dev", "--patch", patchPath], {
      cwd: rootDir,
      stdio: ["ignore", "ignore", "inherit"],
    });
    const cityDid = await waitForPolCity(hostOrigin, hostProc);

    viteServer = await createViteServer({
      configFile: join(rootDir, "apps/web/vite.config.ts"),
      root: join(rootDir, "apps/web"),
      logLevel: "error",
      define: {
        "import.meta.env.VITE_DIRECTORY": JSON.stringify(dirOrigin),
        "import.meta.env.VITE_CITY": JSON.stringify(cityDid),
      },
      server: {
        host: "localhost",
        port: ports.webPort,
        strictPort: true,
        proxy: {
          "/.well-known": { target: hostOrigin, changeOrigin: false },
        },
      },
    });
    await viteServer.listen();

    return await runChild(bombadilBin, buildBombadilArgs(rootDir, webOrigin, options), rootDir);
  } finally {
    if (viteServer) await viteServer.close();
    await stopChildProcess(hostProc);
    rmSync(tempDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const code = await main();
  process.exit(code);
}
