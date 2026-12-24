import { execFile, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Connection, localDaemon, RemoteError, type SshConnectOptions } from "@earendil-works/pi-env";
import { createVolatile, updateVolatile } from "cordis";
import { expect, test, vi } from "vitest";
import {
  assertSafeSandboxVmName,
  buildIronProxyEnv,
  type ExeEgressPolicy,
  exeDevSandbox,
  isBlockedHost,
  isOpenSshPrivateKey,
  isSafeSandboxVmName,
  normalizeOpenSshPrivateKey,
  parseExeCredential,
  parseProxyTokens,
  STAGE_BASE64_CHUNK_BYTES,
} from "../src/sandbox.ts";
import { WorkspaceTransferServer } from "../src/workspace-transfer.ts";

function fakeTarZst(payloadBytes: number): Uint8Array<ArrayBuffer> {
  const payload = randomBytes(payloadBytes);
  const header = Buffer.alloc(512, 0);
  header.write("data.bin", 0, 100, "utf8");
  header.write("0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${payload.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header[156] = "0".charCodeAt(0);
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i] ?? 0;
  header.write(sum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  const pad = (512 - (payload.length % 512)) % 512;
  return new Uint8Array(zstdCompressSync(Buffer.concat([header, payload, Buffer.alloc(pad + 1024, 0)])));
}

test("iron-proxy helpers block SSRF hosts, parse proxy tokens, and build sanitized env", () => {
  expect(isBlockedHost("127.0.0.1")).toBe(true);
  expect(isBlockedHost("localhost")).toBe(true);
  expect(isBlockedHost("169.254.169.254")).toBe(true);
  expect(isBlockedHost("10.0.0.5")).toBe(true);
  expect(isBlockedHost("192.168.1.2")).toBe(true);
  expect(isBlockedHost("::1")).toBe(true);
  expect(isBlockedHost("api.github.com")).toBe(false);

  expect(parseProxyTokens('{"GITHUB_TOKEN":"iron_tok_placeholder"}')).toEqual({
    GITHUB_TOKEN: "iron_tok_placeholder",
  });
  expect(() => parseProxyTokens('{"bad-key":"v"}')).toThrow(/invalid iron-proxy token env key/);

  const env = buildIronProxyEnv({
    proxyUrl: "http://iron-proxy.internal:8080",
    caFile: "/etc/ssl/iron-proxy-ca.pem",
    proxyTokens: { GITHUB_TOKEN: "iron_tok_placeholder" },
    allowHosts: ["api.github.com"],
  });
  expect(env).toEqual({
    HTTP_PROXY: "http://iron-proxy.internal:8080",
    HTTPS_PROXY: "http://iron-proxy.internal:8080",
    ALL_PROXY: "http://iron-proxy.internal:8080",
    NO_PROXY: "169.254.169.254,localhost,127.0.0.1",
    NODE_EXTRA_CA_CERTS: "/etc/ssl/iron-proxy-ca.pem",
    SSL_CERT_FILE: "/etc/ssl/iron-proxy-ca.pem",
    GITHUB_TOKEN: "iron_tok_placeholder",
  });

  expect(() => buildIronProxyEnv({ allowHosts: ["169.254.169.254"] })).toThrow(/blocked iron-proxy allowlist host/);
});

test("exeDevSandbox omits -- in ssh, maps egress none to --egress=integrations with zero integrations and empty proxyEnv, tags VMs, and removes VM", async () => {
  const calls: Array<{
    readonly url: string;
    readonly auth: string | null;
    readonly body: string;
  }> = [];
  const egress = createVolatile<ExeEgressPolicy>("integrations");

  const fetcher: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, auth: headers.get("authorization"), body });
    if (body.startsWith("new --pool=default")) {
      return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("tag ")) {
      return new Response("tagged\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("ssh ")) {
      return new Response("hello-from-kvm\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    return new Response("removed\n", { status: 200, headers: { "x-exe-exit": "0" } });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_test_token",
    image: "exeuntu",
    egress,
    integrations: ["github-proxy"],
    ironProxy: {
      proxyUrl: "http://proxy.local:8080",
      caFile: "/etc/iron-ca.pem",
      proxyTokens: { API_TOKEN: "iron_placeholder_123" },
    },
    fetcher,
  });

  const res = await sandbox.exec({
    language: "js",
    code: "console.log('hello-from-kvm')",
    timeoutMs: 5_000,
  });

  expect(res.exitCode).toBe(0);
  expect(res.stdout).toBe("hello-from-kvm\n");
  expect(calls.length).toBe(4);
  expect(calls[0]?.auth).toBe("Bearer exe1_test_token");
  expect(calls[0]?.body).toContain("--pool=default");
  expect(calls[0]?.body).toContain("--egress=integrations");
  expect(calls[0]?.body).toContain("--integration=github-proxy");
  expect(calls[1]?.body).toMatch(/^tag pol-sbx-[a-z0-9]+ pol-sbx$/);
  expect(calls[2]?.body).toMatch(/^ssh pol-sbx-[a-z0-9]+ '/);
  expect(calls[2]?.body).not.toContain(" sh -lc ");
  expect(calls[2]?.body).toContain("HTTPS_PROXY=");
  expect(calls[2]?.body).toContain("http://proxy.local:8080");
  expect(calls[2]?.body).toContain("API_TOKEN=");
  expect(calls[2]?.body).toContain("iron_placeholder_123");
  expect(calls[2]?.body).toContain("node /tmp/run.mjs");
  expect(calls[3]?.body).toMatch(/^rm pol-sbx-/);

  updateVolatile(egress, createVolatile<ExeEgressPolicy>("none"));
  calls.length = 0;
  await sandbox.exec({ language: "sh", code: "echo hi", timeoutMs: 5_000 });
  expect(calls[0]?.body).toContain("--no-email");
  expect(calls[0]?.body).toContain("--egress=integrations");
  expect(calls[0]?.body).not.toContain("--egress=none");
  expect(calls[0]?.body).not.toContain("--integration=");
  expect(calls[2]?.body).not.toContain("HTTPS_PROXY=");
  expect(calls[2]?.body).not.toContain("API_TOKEN=");

  updateVolatile(egress, createVolatile<ExeEgressPolicy>("all"));
  calls.length = 0;
  await sandbox.exec({ language: "sh", code: "echo all", timeoutMs: 5_000 });
  expect(calls[0]?.body).toContain("--egress=all");
});

test("exeDevSandbox clones golden baseVm via cp + tag + egress all, falls back to new when baseVm is absent, and guards rm prefix", async () => {
  expect(isSafeSandboxVmName("pol-sbx-abc123def456", "pol-sbx", "pol-agent-base")).toBe(true);
  expect(isSafeSandboxVmName("pol-agent-base", "pol-sbx", "pol-agent-base")).toBe(false);
  expect(isSafeSandboxVmName("pol-agent-base", "pol", "pol-agent-base")).toBe(false);
  expect(isSafeSandboxVmName("polis", "pol-sbx", "pol-agent-base")).toBe(false);
  expect(isSafeSandboxVmName("sibian-os", "pol-sbx", "pol-agent-base")).toBe(false);
  expect(isSafeSandboxVmName("pol-sbx-", "pol-sbx", "pol-agent-base")).toBe(false);
  expect(() => assertSafeSandboxVmName("pol-agent-base", "pol-sbx", "pol-agent-base")).toThrow(/refusing to remove non-sandbox VM/);
  expect(() => assertSafeSandboxVmName("sibian-os", "pol-sbx")).toThrow(/refusing to remove non-sandbox VM/);

  const commands: string[] = [];
  let baseExists = true;

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    commands.push(body);
    if (body.startsWith("cp ")) {
      if (!baseExists) {
        return new Response("vm pol-agent-base not found", { status: 404, headers: { "x-exe-exit": "1" } });
      }
      return new Response("cloned\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_base_tok",
    image: "exeuntu",
    baseVm: "pol-agent-base",
    egress: "all",
    fetcher,
  });

  await sandbox.exec({ language: "sh", code: "echo cloned", timeoutMs: 5_000, sessionId: "job-clone" });
  expect(commands[0]).toMatch(/^cp pol-agent-base pol-sbx-[a-z0-9]+ --pool=default --egress=all$/);
  expect(commands[1]).toMatch(/^tag pol-sbx-[a-z0-9]+ pol-sbx$/);
  expect(commands[2]).toMatch(/^ssh pol-sbx-[a-z0-9]+ '/);
  expect(commands[2]).toContain("mkdir -p /workspace");

  commands.length = 0;
  await sandbox.pauseSession?.("job-clone");
  expect(commands).toEqual([expect.stringMatching(/^pause pol-sbx-[a-z0-9]+$/)]);

  commands.length = 0;
  await sandbox.ensureSession?.("job-clone", 5_000);
  sandbox.releaseSession?.("job-clone");
  expect(commands).toEqual([expect.stringMatching(/^resume pol-sbx-[a-z0-9]+$/)]);

  await sandbox.closeSession?.("job-clone");

  baseExists = false;
  commands.length = 0;
  await sandbox.exec({ language: "sh", code: "echo fallback", timeoutMs: 5_000 });
  expect(commands[0]).toMatch(/^cp pol-agent-base pol-sbx-[a-z0-9]+ --pool=default --egress=all$/);
  expect(commands[1]).toMatch(/^new --pool=default --no-email --name pol-sbx-[a-z0-9]+ --image 'exeuntu' --egress=all$/);
  expect(commands[2]).toMatch(/^tag pol-sbx-[a-z0-9]+ pol-sbx$/);
});

test.each(["transfer", "normal", "connect", "cancel"])(
  "workspace restore keeps separate connection and transfer limits (%s)",
  async (mode) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const controller = new AbortController();
    let verified = false;
    const sandbox = exeDevSandbox({
      baseUrl: "https://unit.invalid",
      token: "exe1_restore_test",
      image: "test",
      egress: "none",
      fetcher: async (_, init) => {
        const body = String(init?.body);
        if (body.startsWith("new ") && mode === "connect") vi.advanceTimersByTime(1100);
        if (partUpload.test(body)) {
          vi.advanceTimersByTime(1100);
          if (mode === "cancel") controller.abort(new Error("Cancelled"));
        }
        init?.signal?.throwIfAborted();
        if (body.includes("mkdir -p /workspace") && body.includes("pol-ckpt.tar.zst")) verified = true;
        return new Response(body.startsWith("ssh ") ? '{"exit_code":0}\n' : "ok", { headers: { "x-exe-exit": "0" } });
      },
    });
    try {
      const transferMs = mode === "normal" ? undefined : 2000;
      const result = sandbox.importWorkspace?.(
        "restore",
        new Uint8Array(1),
        1000,
        controller.signal,
        false,
        undefined,
        undefined,
        false,
        transferMs,
      );
      if (mode === "transfer") await result;
      else await expect(result).rejects.toThrow(mode === "cancel" ? /Cancelled/ : /timed out after 1000ms/);
      expect(verified).toBe(mode === "transfer");
    } finally {
      vi.useRealTimers();
      await sandbox.dispose?.();
    }
  },
);

function runVmCommand(body: string, vmDirs: ReadonlyMap<string, { workspace: string; tmp: string }>) {
  const unquote = (raw: string): string => {
    const t = raw.trim();
    return t.startsWith("'") && t.endsWith("'") ? t.slice(1, -1).replace(/'"'"'/g, "'") : t;
  };

  const m = /^ssh\s+([a-z0-9-]+)\s+([\s\S]+)$/i.exec(body);
  const dirs = m?.[1] ? vmDirs.get(m[1]) : undefined;
  if (!dirs || !m?.[2]) return new Response("missing vm", { status: 404, headers: { "x-exe-exit": "1" } });
  const inner = unquote(m[2])
    .replace(/\/workspace(?![A-Za-z0-9_-])/g, dirs.workspace)
    .replace("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${dirs.tmp}`)
    .replace(/\/tmp\/pol-ckpt\.tar\.zst/g, `${dirs.tmp}/pol-ckpt.tar.zst`)
    .replace(/\/tmp\/\.pol-ckpt-/g, `${dirs.tmp}/.pol-ckpt-`);
  const proc = spawnSync("sh", ["-c", inner], {
    cwd: dirs.workspace,
    env: {
      PATH: `${dirname(process.execPath)}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: dirs.tmp,
    },
    timeout: 15_000,
  });
  const ndjson = [
    ...(proc.stdout?.length ? [JSON.stringify({ stdout: proc.stdout.toString("base64") })] : []),
    ...(proc.stderr?.length ? [JSON.stringify({ stderr: proc.stderr.toString("base64") })] : []),
    JSON.stringify({ exit_code: proc.status ?? 1 }),
  ].join("\n");
  return new Response(ndjson, { status: 200, headers: { "content-type": "application/x-ndjson" } });
}

test.each(["raw", "ndjson"])("workspace export preserves binary %s SSH output without a second encoding", async (format) => {
  const archive = fakeTarZst(130_000);
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "test",
    image: "exeuntu",
    egress: "none",
    async fetcher(_input, init) {
      if (!String(init?.body).includes("tar ")) return new Response("ok", { headers: { "x-exe-exit": "0" } });
      if (format === "raw") return new Response(archive, { headers: { "x-exe-exit": "0" } });
      const frames = [archive.subarray(0, 65535), archive.subarray(65535)].map((part) =>
        JSON.stringify({ stdout: Buffer.from(part).toString("base64") }),
      );
      return new Response([...frames, JSON.stringify({ exit_code: 0 })].join("\n"), {
        headers: { "content-type": "application/x-ndjson" },
      });
    },
  });
  try {
    await sandbox.ensureSession?.("archive", 5_000);
    const result = await sandbox.exportWorkspace?.("archive", 5_000);
    expect(result && Buffer.compare(result, archive)).toBe(0);
  } finally {
    await sandbox.dispose?.();
  }
});

test("a scoped presentation transfers in one authenticated read and retries reuse only verified bytes", async () => {
  const gate = new WorkspaceTransferServer();
  const root = mkdtempSync(join(tmpdir(), "pol-stage-"));
  const path = "bots/.task-ag_1234567890abcdef/inputs/deck.pptx";
  const file = { path, bytes: randomBytes(28_223_123), reuseIfUnchanged: true };
  const requests: Request[] = [];
  let parts = 0;
  const cancel = new AbortController();
  let response: "original" | "corrupt" | "unavailable" | "cancel" = "original";
  const server = createServer(async (req, res) => {
    const request = new Request("http://localhost" + req.url, { headers: { authorization: req.headers.authorization ?? "" } });
    requests.push(request);
    if (response === "unavailable") {
      res.writeHead(503).end();
      return;
    }
    const reply = await gate.handle(request);
    res.writeHead(reply.status);
    res.end(response === "corrupt" ? Buffer.from("short") : Buffer.from(await reply.arrayBuffer()));
  });
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_stage_tok",
    image: "exeuntu",
    egress: "all",
    fetcher: async (_, init) => {
      const body = String(init?.body);
      if (!body.startsWith("ssh ")) return new Response("ok", { headers: { "x-exe-exit": "0" } });
      if (body.includes("dd of=") || (body.includes(".pol-parts-") && body.includes("base64 -d > "))) {
        parts++;
        if (parts > 8) return new Response('{"exit_code":1}\n', { headers: { "content-type": "application/x-ndjson" } });
      }
      const script = body
        .replace(/^ssh [a-z0-9-]+ '/, "")
        .slice(0, -1)
        .replace(/'"'"'/g, "'")
        .replaceAll("/workspace", root);
      init?.signal?.throwIfAborted();
      const output = await promisify(execFile)("sh", ["-c", script], { env: { PATH: process.env.PATH } }).catch(() => undefined);
      if (response === "cancel" && output?.stdout.trim() === "ready") cancel.abort();
      return new Response(
        [
          JSON.stringify({ stdout: Buffer.from(output?.stdout ?? "").toString("base64") }),
          JSON.stringify({ exit_code: output ? 0 : 1 }),
        ].join("\n"),
        { headers: { "content-type": "application/x-ndjson" } },
      );
    },
  });
  try {
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("missing listener");
    const pull = (source: Parameters<typeof gate.issueFilePull>[1]) =>
      gate.issueFilePull(
        { jobId: "job", asker: "owner", owner: "owner", gateUrl: "http://127.0.0.1:" + address.port + "/pol-agent-gate" },
        source,
      );
    const stage = () => sandbox.stageFiles?.("s-1", [file], 10000, undefined, undefined, pull);
    await stage();
    expect(parts).toBe(0);
    expect(requests).toHaveLength(1);
    const first = requests[0];
    if (!first) throw new Error("missing transfer");
    expect((await gate.handle(first)).status).toBe(401);
    const destination = join(root, path);
    expect(file.bytes.equals(readFileSync(destination))).toBe(true);
    await stage();
    expect(requests).toHaveLength(1);
    writeFileSync(destination, "keep");
    response = "corrupt";
    await expect(stage()).rejects.toThrow();
    expect(requests).toHaveLength(2);
    const second = requests[1];
    if (!second) throw new Error("missing retry");
    expect((await gate.handle(second)).status).toBe(401);
    expect(readFileSync(destination, "utf8")).toBe("keep");
    expect(readdirSync(dirname(destination))).toEqual(["deck.pptx"]);
    response = "unavailable";
    const photo = { path: "inputs/photo.jpg", bytes: randomBytes(65000) };
    await sandbox.stageFiles?.("s-1", [photo], 10000, undefined, undefined, pull);
    expect(requests).toHaveLength(3);
    expect(readFileSync(join(root, photo.path)).equals(photo.bytes)).toBe(true);
    expect(parts).toBeGreaterThan(0);
    const offline = vi.fn(pull);
    const isolated = { path: "inputs/isolated.jpg", bytes: randomBytes(65000) };
    await sandbox.stageFiles?.("offline", [isolated], 10000, undefined, false, offline);
    expect(offline).not.toHaveBeenCalled();
    expect(readFileSync(join(root, isolated.path)).equals(isolated.bytes)).toBe(true);
    response = "cancel";
    await expect(sandbox.stageFiles?.("s-1", [{ path, bytes: photo.bytes }], 10000, cancel.signal, undefined, pull)).rejects.toThrow();
    expect(cancel.signal.aborted).toBe(true);
    expect(readFileSync(destination, "utf8")).toBe("keep");
    expect(readdirSync(dirname(destination))).toEqual(["deck.pptx"]);
  } finally {
    await sandbox.dispose?.();
    server.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);

test("exeDevSandbox stageFiles chunks large inputs <= 36KB and exportWorkspace/importWorkspace round-trips .tar.zst archives", async () => {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-sbx-archive-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const sshBodies: string[] = [];
  let writing = 0;
  let maxWriting = 0;
  let skipPart = false;

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.startsWith("new ")) {
      const m = /--name\s+([a-z0-9-]+)/i.exec(body);
      const vmName = m?.[1] ?? "pol-sbx-test";
      const workspace = join(vmRoot, vmName, "workspace");
      const tmp = join(vmRoot, vmName, "tmp");
      mkdirSync(workspace, { recursive: true });
      mkdirSync(tmp, { recursive: true });
      vmDirs.set(vmName, { workspace, tmp });
      return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("tag ") || body.startsWith("rm ")) {
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("ssh ")) {
      sshBodies.push(body);
      if (body.includes("base64 -d")) {
        if (skipPart) {
          skipPart = false;
          return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
        }
        writing++;
        maxWriting = Math.max(maxWriting, writing);
        expect(Buffer.byteLength(body)).toBeLessThan(64_000);
        await new Promise((resolve) => setTimeout(resolve, writing === 1 ? 7 : 1));
        writing--;
      }
      return runVmCommand(body, vmDirs);
    }
    return new Response("bad", { status: 400, headers: { "x-exe-exit": "1" } });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_stage_tok",
    image: "exeuntu",
    egress: "none",
    fetcher,
  });

  try {
    await expect(sandbox.stageFiles?.("s-1", [{ path: "../etc/passwd", bytes: new Uint8Array([1, 2, 3]) }], 5_000)).rejects.toThrow(
      /escapes \/workspace/,
    );

    const largeBytes = new Uint8Array(randomBytes(460_015));
    const noteBytes = new Uint8Array(Buffer.from("# Manuscript\nChapter 1\n", "utf8"));

    sshBodies.length = 0;
    await sandbox.stageFiles?.(
      "s-1",
      [
        { path: "inputs/manuscript.bin", bytes: largeBytes },
        { path: "inputs/outline.md", bytes: noteBytes },
      ],
      10_000,
    );

    expect(maxWriting).toBeGreaterThan(1);
    expect(maxWriting).toBeLessThanOrEqual(8);
    maxWriting = 0;
    const stageCalls = sshBodies.filter((b) => b.includes("dd of=") || (b.includes(".pol-parts-") && b.includes("base64 -d > ")));
    expect(stageCalls.length).toBeGreaterThanOrEqual(3);
    for (const body of stageCalls) {
      expect(body.length).toBeLessThan(STAGE_BASE64_CHUNK_BYTES + 512);
    }

    const archive = await sandbox.exportWorkspace?.("s-1", 10_000);
    expect(archive).toBeDefined();
    expect(archive && archive.byteLength > 0).toBe(true);

    if (archive) {
      await sandbox.importWorkspace?.("s-2", archive, 10_000);
    }
    const vm2Entry = [...vmDirs.entries()][1];
    expect(vm2Entry).toBeDefined();
    if (vm2Entry) {
      const ws2 = vm2Entry[1].workspace;
      const restoredBin = new Uint8Array(readFileSync(join(ws2, "inputs", "manuscript.bin")));
      expect(Buffer.compare(restoredBin, largeBytes)).toBe(0);
      expect(maxWriting).toBeGreaterThan(1);
      expect(maxWriting).toBeLessThanOrEqual(8);
      expect(readFileSync(join(ws2, "inputs", "outline.md"), "utf8")).toBe("# Manuscript\nChapter 1\n");
      expect(readdirSync(vm2Entry[1].tmp).filter((name) => name.startsWith("pol-ckpt."))).toEqual([]);
      skipPart = true;
      await expect(sandbox.stageFiles?.("s-2", [{ path: "inputs/outline.md", bytes: largeBytes }], 10_000)).rejects.toThrow();
      expect(readdirSync(join(ws2, "inputs")).sort()).toEqual(["manuscript.bin", "outline.md"]);
      expect(readFileSync(join(ws2, "inputs", "outline.md"), "utf8")).toBe("# Manuscript\nChapter 1\n");
      if (archive) {
        skipPart = true;
        await expect(sandbox.importWorkspace?.("s-2", archive, 10_000)).rejects.toThrow();
      }
      await sandbox.stageFiles?.("s-2", [{ path: "inputs/a b'c.txt", bytes: new Uint8Array() }], 5_000);
      expect(readFileSync(join(ws2, "inputs", "a b'c.txt"))).toHaveLength(0);
      maxWriting = 0;
      const graphics = Array.from({ length: 12 }, (_, n) => ({ path: `inputs/slide-${n}`, bytes: noteBytes }));
      await sandbox.stageFiles?.("s-2", graphics, 10_000);
      expect(maxWriting).toBeGreaterThan(1);
      expect(maxWriting).toBeLessThanOrEqual(8);
      await sandbox.stageFiles?.(
        "s-2",
        [
          { path: "inputs/temp", bytes: largeBytes },
          { path: "inputs/./temp", bytes: noteBytes },
        ],
        10_000,
      );
      expect(readFileSync(join(ws2, "inputs", "temp"))).toEqual(Buffer.from(noteBytes));
      await expect(sandbox.importWorkspace?.("s-2", new Uint8Array([1, 2, 3]), 10000)).rejects.toThrow();
      expect(readFileSync(join(ws2, "inputs", "outline.md"), "utf8")).toBe("# Manuscript\nChapter 1\n");
    }
  } finally {
    await sandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 30_000);

test("exeDevSandbox decodes application/x-ndjson stdout, stderr, exit_code, and attaches exe.dev integrations", async () => {
  const calls: Array<{
    readonly body: string;
    readonly accept: string | null;
  }> = [];
  const fetcher: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ body, accept: headers.get("accept") });
    if (body.startsWith("new ") || body.startsWith("tag ")) {
      return new Response(`${JSON.stringify({ exit_code: 0 })}\n`, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    }
    if (body.startsWith("ssh ")) {
      const ndjson = [
        JSON.stringify({ stdout: Buffer.from("ok-out\n").toString("base64") }),
        "",
        JSON.stringify({ stderr: Buffer.from("warn-err\n").toString("base64") }),
        JSON.stringify({ exit_code: 7 }),
      ].join("\n");
      return new Response(ndjson, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    }
    return new Response(`${JSON.stringify({ exit_code: 0 })}\n`, {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_ndjson_token",
    image: "exeuntu",
    egress: "integrations",
    integrations: ["weather-api", "github-proxy"],
    fetcher,
  });

  const res = await sandbox.exec({ language: "sh", code: "exit 7", timeoutMs: 5_000 });
  expect(calls[0]?.accept).toContain("application/x-ndjson");
  expect(calls[0]?.body).not.toContain("--sandbox");
  expect(calls[0]?.body).toContain("--no-email");
  expect(calls[0]?.body).toContain("--integration=weather-api");
  expect(calls[0]?.body).toContain("--integration=github-proxy");
  expect(res.stdout).toBe("ok-out\n");
  expect(res.stderr).toBe("warn-err\n");
  expect(res.exitCode).toBe(7);
});

test("the SDK rejects truncated SSH output without replaying a command or following redirects", async () => {
  const commands: string[] = [];
  const backend = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "test",
    image: "exeuntu",
    egress: "none",
    async fetcher(_url, init) {
      expect(init?.redirect).toBe("error");
      const command = String(init?.body);
      commands.push(command);
      if (command.startsWith("ssh "))
        return new Response(JSON.stringify({ stdout: Buffer.from("unfinished").toString("base64") }), {
          headers: { "content-type": "application/x-ndjson" },
        });
      return new Response("ok");
    },
  });
  try {
    await expect(backend.exec({ language: "sh", code: "echo once", timeoutMs: 5000 })).rejects.toThrow(/exit status|connection ended/);
    expect(commands.filter((c) => c.startsWith("ssh "))).toHaveLength(1);
    expect(commands.filter((c) => c.startsWith("rm "))).toHaveLength(1);
  } finally {
    await backend.dispose?.();
  }
});

test("exeDevSandbox cleans up VM on timeout and reports cleanup errors via onCleanupError", async () => {
  const removed: string[] = [];
  const cleanupErrors: Array<{
    readonly vmName: string;
    readonly message: string;
  }> = [];
  let failRm = false;

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.startsWith("new --pool=default") || body.startsWith("tag ")) {
      return new Response("ok", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("rm ")) {
      removed.push(body);
      if (failRm) {
        return new Response("rm failed on backend", { status: 500, headers: { "x-exe-exit": "1" } });
      }
      return new Response("ok", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (failRm) {
      return new Response("done\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_test_token",
    image: "exeuntu",
    egress: "integrations",
    fetcher,
    onCleanupError: (vmName, err) => {
      cleanupErrors.push({ vmName, message: err instanceof Error ? err.message : String(err) });
    },
  });

  const res = await sandbox.exec({ language: "py", code: "while True: pass", timeoutMs: 40 });
  expect(res.timedOut).toBe(true);
  expect(res.exitCode).toBe(124);
  expect(removed.length).toBe(1);
  expect(cleanupErrors.length).toBe(0);

  failRm = true;
  const okRes = await sandbox.exec({ language: "sh", code: "echo ok", timeoutMs: 5_000 });
  expect(okRes.exitCode).toBe(0);
  expect(cleanupErrors.length).toBe(1);
  expect(cleanupErrors[0]?.vmName).toMatch(/^pol-sbx-/);
  expect(cleanupErrors[0]?.message).toContain("exe.dev rm failed");
});

test.each([0, 1])("cancelling waiter %i preserves the other bot’s shared boot and resume", async (cancel) => {
  const requests: string[] = [];
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sandbox = exeDevSandbox({
    baseUrl: "https://unit.invalid",
    token: "exe1_shared_test",
    image: "test",
    egress: "none",
    fetcher: async (_, init) => {
      const [command = ""] = String(init?.body).split(" ");
      requests.push(command);
      if (command === "new") {
        start();
        await ready;
      }
      init?.signal?.throwIfAborted();
      return new Response("ok", { headers: { "x-exe-exit": "0" } });
    },
  });
  try {
    const controller = new AbortController();
    const ensure = sandbox.ensureSession;
    if (!ensure) throw new Error("Missing session support");
    const join = (index: number) => ensure("personal", 5000, index === cancel ? controller.signal : undefined);
    const first = join(0);
    await started;
    const second = join(1);
    const result = Promise.allSettled([first, second]);
    controller.abort(new Error("Cancelled by one bot"));
    release();
    const outcomes = await result;
    expect(outcomes[cancel]).toMatchObject({ status: "rejected", reason: controller.signal.reason });
    expect(outcomes[1 - cancel]?.status).toBe("fulfilled");
    expect(requests.filter((cmd) => cmd === "new")).toHaveLength(1);
    await sandbox.pauseSession?.("personal");
    await Promise.all([join(2), join(3)]);
    expect(requests.filter((cmd) => cmd === "resume")).toHaveLength(1);
    sandbox.releaseSession?.("personal");
    sandbox.releaseSession?.("personal");
  } finally {
    release();
    await sandbox.dispose?.();
  }
});

test("a new waiter can outlive a cancelled boot without inheriting its failure or racing cleanup", async () => {
  const controller = new AbortController();
  const requests: string[] = [];
  let release!: () => void;
  const removing = new Promise<void>((resolve) => {
    release = resolve;
  });
  const sandbox = exeDevSandbox({
    baseUrl: "https://unit.invalid",
    token: "exe1_stop_test",
    image: "test",
    egress: "none",
    maxSessions: 1,
    fetcher: async (_, init) => {
      const body = String(init?.body);
      requests.push(body);
      if (body.startsWith("ssh ") && !controller.signal.aborted) controller.abort(new Error("Stopped"));
      if (body.startsWith("rm ")) await removing;
      return new Response("ok", { headers: { "x-exe-exit": "0" } });
    },
  });
  try {
    const ensure = sandbox.ensureSession;
    if (!ensure) throw new Error("Missing session support");
    const first = expect(ensure("shared", 5000, controller.signal)).rejects.toThrow("Stopped");
    await vi.waitFor(() => expect(requests.some((body) => body.startsWith("rm "))).toBe(true));
    const name = /--name (pol-sbx-[a-z0-9]+)/.exec(requests[0] ?? "")?.[1];
    const joined = Promise.allSettled([ensure("shared", 5000), ensure("shared", 5000)]);
    const cancel = new AbortController();
    const leaving = ensure("shared", 5000, cancel.signal);
    cancel.abort(new Error("Left during cleanup"));
    await expect(leaving).rejects.toThrow("Left during cleanup");
    await expect(ensure("shared", 15)).rejects.toThrow("timed out after 15ms");
    expect(requests.filter((body) => body.startsWith("new "))).toHaveLength(1);
    release();
    await first;
    expect(await joined).toEqual([
      { status: "fulfilled", value: undefined },
      { status: "fulfilled", value: undefined },
    ]);
    expect(requests.filter((body) => body.startsWith("rm "))).toEqual([`rm ${name}`]);
    expect(requests.filter((body) => body.startsWith("new "))).toHaveLength(2);
    expect(sandbox.vmNameOf?.("shared")).toMatch(/^pol-sbx-/);
    expect(sandbox.vmNameOf?.("shared")).not.toBe(name);
  } finally {
    release();
    await sandbox.dispose?.();
  }
});

test("exeDevSandbox deduplicates concurrent session boots, evicts LRU sessions at maxSessions, expires idle TTL, and disposes", async () => {
  const created: string[] = [];
  const removed: string[] = [];

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.startsWith("new ")) {
      const m = /--name\s+([a-z0-9-]+)/i.exec(body);
      const vm = m?.[1] ?? "unknown";
      created.push(vm);
      await new Promise((r) => setTimeout(r, 15));
      return new Response("created", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("rm ")) {
      removed.push(body.slice(3).trim());
      return new Response("removed", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    return new Response("ran\n", { status: 200, headers: { "x-exe-exit": "0" } });
  };

  let ttlMs = 5_000;
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_session_token",
    image: "exeuntu",
    egress: "none",
    maxSessions: 2,
    sessionIdleTtlMs: () => ttlMs,
    fetcher,
  });

  const [r1, r2] = await Promise.all([
    sandbox.exec({ language: "sh", code: "echo 1", timeoutMs: 5_000, sessionId: "job-1" }),
    sandbox.exec({ language: "sh", code: "echo 2", timeoutMs: 5_000, sessionId: "job-1" }),
  ]);
  expect(created.length).toBe(1);
  expect(r1.sandboxId).toBe(created[0]);
  expect(r2.sandboxId).toBe(created[0]);
  expect(removed.length).toBe(0);

  await new Promise((r) => setTimeout(r, 5));
  const rJob2 = await sandbox.exec({ language: "sh", code: "echo a", timeoutMs: 5_000, sessionId: "job-2" });
  expect(created.length).toBe(2);
  expect(rJob2.sandboxId).toBe(created[1]);
  expect(removed.length).toBe(0);

  await new Promise((r) => setTimeout(r, 5));
  await sandbox.exec({ language: "sh", code: "echo touch", timeoutMs: 5_000, sessionId: "job-1" });

  await new Promise((r) => setTimeout(r, 5));
  const rJob3 = await sandbox.exec({ language: "sh", code: "echo b", timeoutMs: 5_000, sessionId: "job-3" });
  expect(created.length).toBe(3);
  expect(rJob3.sandboxId).toBe(created[2]);
  expect(removed).toEqual([created[1]]);

  await sandbox.closeSession?.("job-1");
  expect(removed).toEqual([created[1], created[0]]);

  ttlMs = 45;
  await sandbox.exec({ language: "sh", code: "echo reset-ttl", timeoutMs: 5_000, sessionId: "job-3" });
  await new Promise((r) => setTimeout(r, 90));
  expect(removed).toEqual([created[1], created[0], created[2]]);

  ttlMs = 10_000;
  const rJob4 = await sandbox.exec({ language: "sh", code: "echo d", timeoutMs: 5_000, sessionId: "job-4" });
  expect(rJob4.sandboxId).toBe(created[3]);
  await sandbox.dispose?.();
  expect(removed).toEqual([created[1], created[0], created[2], created[3]]);
});

test("exeDevSandbox gzips large .pol/plugins.json into one batch, memoizes unchanged host metadata, caches tag 422, excludes caches on export, and retries gateway 502", async () => {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-sbx-opt-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const commands: string[] = [];
  let failExportOnce = true;

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    commands.push(body);
    if (body.startsWith("new ")) {
      const m = /--name\s+([a-z0-9-]+)/i.exec(body);
      const vmName = m?.[1] ?? "pol-sbx-opt";
      const workspace = join(vmRoot, vmName, "workspace");
      const tmp = join(vmRoot, vmName, "tmp");
      mkdirSync(workspace, { recursive: true });
      mkdirSync(tmp, { recursive: true });
      vmDirs.set(vmName, { workspace, tmp });
      return new Response("created\n", {
        status: 200,
        headers: { "x-exe-exit": "0" },
      });
    }
    if (body.startsWith("tag ")) {
      return new Response("command tag not allowed\n", {
        status: 422,
        headers: { "x-exe-exit": "1" },
      });
    }
    if (body.startsWith("rm ")) {
      return new Response("ok\n", {
        status: 200,
        headers: { "x-exe-exit": "0" },
      });
    }
    if (body.startsWith("ssh ")) {
      if (body.includes("tar ") && failExportOnce) {
        failExportOnce = false;
        return new Response("bad gateway", {
          status: 502,
          headers: { "x-exe-exit": "1" },
        });
      }
      return runVmCommand(body, vmDirs);
    }
    return new Response("bad", { status: 400, headers: { "x-exe-exit": "1" } });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_restricted_pool_tok",
    image: "exeuntu",
    egress: "none",
    fetcher,
  });

  try {
    const schemasObj: Record<string, Record<string, unknown>> = {};
    for (let i = 0; i < 180; i++) {
      schemasObj[`plugin${i}`] = {
        list: {
          effect: "read",
          doc: `List public items for plugin ${i} with pagination and filtering.`,
          args: {
            type: "map",
            fields: {
              query: { type: "string" },
              limit: { type: "integer" },
              cursor: { type: "string" },
            },
          },
        },
        show: {
          effect: "read",
          doc: `Inspect one record in plugin ${i}.`,
          args: {
            type: "map",
            req: ["id"],
            fields: { id: { type: "string" } },
          },
        },
      };
    }
    const bigSchemaBytes = new Uint8Array(Buffer.from(JSON.stringify(schemasObj), "utf8"));
    expect(bigSchemaBytes.byteLength).toBeGreaterThan(50_000);

    await sandbox.stageFiles?.(
      "s-opt",
      [
        {
          path: ".pol/plugins.json",
          bytes: bigSchemaBytes,
          reuseIfUnchanged: true,
        },
        {
          path: ".pol/SOUL.md",
          bytes: new Uint8Array(Buffer.from("Concise", "utf8")),
          reuseIfUnchanged: true,
        },
      ],
      10_000,
    );
    const firstStageSsh = commands.filter((c) => c.startsWith("ssh ") && c.includes("base64 -d"));
    expect(firstStageSsh).toHaveLength(1);
    expect(firstStageSsh[0]).toContain("gzip -dc");
    expect(commands.filter((c) => c.includes("dd of="))).toHaveLength(0);

    const beforeReuse = commands.length;
    await sandbox.stageFiles?.(
      "s-opt",
      [
        {
          path: ".pol/plugins.json",
          bytes: bigSchemaBytes,
          reuseIfUnchanged: true,
        },
        {
          path: ".pol/SOUL.md",
          bytes: new Uint8Array(Buffer.from("Concise", "utf8")),
          reuseIfUnchanged: true,
        },
      ],
      10_000,
    );
    expect(commands.slice(beforeReuse)).toEqual([]);

    const vm1 = [...vmDirs.values()][0];
    if (!vm1) throw new Error("Expected VM workspace");
    mkdirSync(join(vm1.workspace, "__pycache__"), { recursive: true });
    writeFileSync(join(vm1.workspace, "__pycache__", "mod.pyc"), "bytecode");
    writeFileSync(join(vm1.workspace, "answer.txt"), "42");

    const archive = await sandbox.exportWorkspace?.("s-opt", 10_000);
    expect(archive).toBeDefined();
    expect(archive && archive.byteLength > 0).toBe(true);

    await sandbox.importWorkspace?.("s-opt-2", archive!, 10_000);
    expect(commands.filter((c) => c.startsWith("tag "))).toHaveLength(1);
    const vm2 = [...vmDirs.values()][1];
    if (!vm2) throw new Error("Expected second VM workspace");
    expect(readFileSync(join(vm2.workspace, "answer.txt"), "utf8")).toBe("42");
    expect(readdirSync(vm2.workspace)).not.toContain("__pycache__");
    expect(readdirSync(join(vm2.workspace, ".pol"))).not.toContain("plugins.json");
  } finally {
    await sandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 30_000);

test("exeDevSandbox openExecutionEnv forwards proxyEnv over shellEnv and closes pooled SSH connections on closeSession and dispose", async () => {
  let vmSeq = 0;
  const createdConns = new Map<string, { readonly execEnvs: Record<string, string>[]; closed: number }>();

  const fetcher: typeof fetch = async (_input, init) => {
    const body = String(init?.body ?? "");
    if (body.startsWith("new ") || body.startsWith("cp ")) {
      const m = /--name=([a-z0-9-]+)/i.exec(body);
      const vmName = m?.[1] ?? `pol-sbx-ssh-${++vmSeq}`;
      return new Response(JSON.stringify({ vm_name: vmName }), {
        status: 200,
        headers: { "content-type": "application/json", "x-exe-exit": "0" },
      });
    }
    if (body.startsWith("tag ") || body.startsWith("rm ") || body.startsWith("ssh ")) {
      return new Response("ok", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    return new Response("bad", { status: 400, headers: { "x-exe-exit": "1" } });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_ssh_pool_tok",
    image: "exeuntu",
    egress: "integrations",
    ironProxy: {
      proxyUrl: "http://iron-proxy.internal:8080",
      caFile: "/etc/ssl/iron-proxy-ca.pem",
      proxyTokens: { GITHUB_TOKEN: "iron_tok_real" },
    },
    sshIdentityFile: "/tmp/id_ed25519",
    sshKnownHostsFile: "/tmp/known_hosts",
    fetcher,
    createSshConnection: (connectOpts) => {
      const record = { execEnvs: [] as Record<string, string>[], closed: 0 };
      createdConns.set(connectOpts.host, record);
      return {
        async info() {
          return {
            protocol: 1,
            version: "1",
            os: "linux",
            arch: "x86_64",
            home: "/home/exedev",
            tmpdir: "/tmp",
            separator: "/",
            cwd: "/workspace",
            driveCwds: {},
            pid: 1,
          };
        },
        async session() {
          return 1;
        },
        async request(op: string, json: Record<string, unknown>) {
          if (op === "exec" && json.env && typeof json.env === "object") {
            record.execEnvs.push({ ...(json.env as Record<string, string>) });
          }
          return { json: { exitCode: 0 }, payload: new Uint8Array(), session: 1 };
        },
        kill() {},
        async close() {
          record.closed += 1;
        },
      } as unknown as Connection;
    },
  });

  const env1 = await sandbox.openExecutionEnv?.({
    sessionId: "ssh-session-1",
    shellEnv: {
      POL_BOT: "pol",
      HTTP_PROXY: "http://untrusted.local:9999",
      GITHUB_TOKEN: "spoofed_tok",
    },
  });
  expect(env1).toBeDefined();
  if (!env1) throw new Error("Expected env1");
  const execRes = await env1.exec("echo hi", undefined, BACKGROUND_CONTEXT);
  expect(execRes.ok).toBe(true);

  const vm1 = sandbox.vmNameOf?.("ssh-session-1");
  expect(vm1).toBeDefined();
  const conn1 = createdConns.get(`${vm1}.exe.xyz`);
  expect(conn1).toBeDefined();
  expect(conn1?.execEnvs).toHaveLength(1);
  expect(conn1?.execEnvs[0]).toMatchObject({
    POL_BOT: "pol",
    HTTP_PROXY: "http://iron-proxy.internal:8080",
    HTTPS_PROXY: "http://iron-proxy.internal:8080",
    ALL_PROXY: "http://iron-proxy.internal:8080",
    NODE_EXTRA_CA_CERTS: "/etc/ssl/iron-proxy-ca.pem",
    SSL_CERT_FILE: "/etc/ssl/iron-proxy-ca.pem",
    GITHUB_TOKEN: "iron_tok_real",
  });

  const options = { sessionId: "ssh-session-1", allowNet: false };
  await expect(sandbox.openOfflineEnv!(options, "/workspace/bots/editor")).rejects.toThrow("Invalid writing workspace");
  const offline = await sandbox.openOfflineEnv!(options, "/workspace/bots/.task-ag_0123456789abcdef");
  expect(offline.cwd).toBe("/workspace");
  await offline.cleanup(BACKGROUND_CONTEXT);
  expect(sandbox.vmNameOf?.(options.sessionId)).toBe(vm1);
  expect(conn1?.closed).toBe(0);
  expect(conn1?.execEnvs).toHaveLength(1);

  await sandbox.closeSession?.("ssh-session-1");
  expect(conn1?.closed).toBe(1);

  const env2 = await sandbox.openExecutionEnv?.({ sessionId: "ssh-session-2" });
  expect(env2).toBeDefined();
  const vm2 = sandbox.vmNameOf?.("ssh-session-2");
  expect(vm2).toBeDefined();
  const conn2 = createdConns.get(`${vm2}.exe.xyz`);
  expect(conn2?.closed).toBe(0);

  await sandbox.dispose?.();
  expect(conn2?.closed).toBe(1);
});

test("exeDevSandbox retries a transient gateway 502 on initial workspace SSH after cloning a VM", async () => {
  let sshCalls = 0;
  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.startsWith("cp ") || body.startsWith("tag ") || body.startsWith("rm ")) {
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("ssh ")) {
      sshCalls++;
      if (sshCalls === 1) {
        return new Response("bad gateway", { status: 502, headers: { "x-exe-exit": "1" } });
      }
      return new Response(JSON.stringify({ exit_code: 0 }), {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    }
    return new Response("bad", { status: 400, headers: { "x-exe-exit": "1" } });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_boot_retry_tok",
    image: "exeuntu",
    baseVm: "pol-agent-base",
    egress: "all",
    fetcher,
  });

  try {
    await expect(sandbox.ensureSession?.("boot-retry-502", 5_000)).resolves.toBeUndefined();
    expect(sshCalls).toBe(2);
    expect(sandbox.hasSession?.("boot-retry-502")).toBe(true);
  } finally {
    await sandbox.dispose?.();
  }
});

test("exeDevSandbox removes ephemeral !sessionId VMs when ssh exec fails with HTTP >= 400, transport error, or caller AbortSignal", async () => {
  const createdVms: string[] = [];
  const removedVms: string[] = [];
  let mode: "http500" | "transport" | "abort-ssh" | "abort-tag" | "ok" = "http500";
  let activeAbort: AbortController | undefined;

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_ephemeral_cleanup_tok",
    image: "exeuntu",
    egress: "integrations",
    maxSessions: 1,
    fetcher: async (_input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.startsWith("new ")) {
        const matched = /--name\s+([a-z0-9-]+)/i.exec(body);
        const vmName = matched?.[1] ?? `pol-sbx-eph-${createdVms.length + 1}`;
        createdVms.push(vmName);
        return new Response(JSON.stringify({ vm_name: vmName }), {
          status: 200,
          headers: { "content-type": "application/json", "x-exe-exit": "0" },
        });
      }
      if (body.startsWith("tag ")) {
        if (mode === "abort-tag") {
          activeAbort?.abort(new Error("caller cancelled during tag"));
          throw new Error("aborted during tag");
        }
        return new Response("tagged\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh ")) {
        if (init?.signal?.aborted) {
          throw init.signal.reason ?? new Error("already aborted");
        }
        if (mode === "http500") {
          return new Response("gateway error during exec\n", { status: 500, headers: { "x-exe-exit": "1" } });
        }
        if (mode === "transport") {
          throw new TypeError("fetch failed");
        }
        if (mode === "abort-ssh") {
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("caller aborted")), { once: true });
            activeAbort?.abort(new Error("caller cancelled during ssh"));
          });
        }
        return new Response("ephemeral-ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("rm ")) {
        expect(init?.signal?.aborted).toBe(false);
        removedVms.push(body.slice(3).trim());
        return new Response("removed\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });

  mode = "http500";
  await expect(sandbox.exec({ language: "sh", code: "echo 1", timeoutMs: 5_000 })).rejects.toThrow(/cloud computer stopped/i);
  expect(removedVms).toEqual([createdVms[0]]);

  mode = "transport";
  await expect(sandbox.exec({ language: "sh", code: "echo 2", timeoutMs: 5_000 })).rejects.toThrow(/ssh connection ended/);
  expect(removedVms).toEqual([createdVms[0], createdVms[1]]);

  mode = "abort-ssh";
  activeAbort = new AbortController();
  await expect(sandbox.exec({ language: "sh", code: "echo 3", timeoutMs: 5_000, signal: activeAbort.signal })).rejects.toThrow(
    /caller cancelled during ssh/,
  );
  expect(removedVms).toEqual([createdVms[0], createdVms[1], createdVms[2]]);

  mode = "abort-tag";
  activeAbort = new AbortController();
  await expect(sandbox.exec({ language: "sh", code: "echo 4", timeoutMs: 5_000, signal: activeAbort.signal })).rejects.toThrow(
    /caller cancelled during tag/,
  );
  expect(removedVms).toEqual([createdVms[0], createdVms[1], createdVms[2], createdVms[3]]);

  mode = "ok";
  const ok = await sandbox.exec({ language: "sh", code: "echo 5", timeoutMs: 5_000 });
  expect(ok.stdout).toBe("ephemeral-ok\n");
  expect(removedVms).toEqual(createdVms);
  expect(removedVms).toHaveLength(5);
});

function makeTestOpenSshEd25519Key(): string {
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  const pub = Buffer.from(jwk.x ?? "", "base64url");
  const seed = Buffer.from(jwk.d ?? "", "base64url");
  const str = (b: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(b.length, 0);
    return Buffer.concat([len, b]);
  };
  const keyType = Buffer.from("ssh-ed25519", "utf8");
  const publicBlob = Buffer.concat([str(keyType), str(pub)]);
  const checkInt = Buffer.alloc(8);
  checkInt.writeUInt32BE(0x11223344, 0);
  checkInt.writeUInt32BE(0x11223344, 4);
  const privRaw = Buffer.concat([checkInt, str(keyType), str(pub), str(Buffer.concat([seed, pub])), str(Buffer.from("pol-test", "utf8"))]);
  const padLen = (8 - (privRaw.length % 8)) % 8;
  const padding = Buffer.from(Array.from({ length: padLen }, (_, i) => i + 1));
  const privBlob = Buffer.concat([privRaw, padding]);
  const one = Buffer.alloc(4);
  one.writeUInt32BE(1, 0);
  const full = Buffer.concat([
    Buffer.from("openssh-key-v1\0", "utf8"),
    str(Buffer.from("none", "utf8")),
    str(Buffer.from("none", "utf8")),
    str(Buffer.alloc(0)),
    one,
    str(publicBlob),
    str(privBlob),
  ]);
  const b64 =
    full
      .toString("base64")
      .match(/.{1,70}/g)
      ?.join("\n") ?? "";
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${b64}\n-----END OPENSSH PRIVATE KEY-----\n`;
}

test("ExeCredential normalizes escaped OpenSSH keys and signs cached exe0 API tokens locally", async () => {
  const key = makeTestOpenSshEd25519Key();
  const escaped = key.replaceAll("\n", "\\n");
  const normalized = normalizeOpenSshPrivateKey(escaped);
  expect(normalized).toBe(key);
  expect(isOpenSshPrivateKey(escaped)).toBe(true);
  expect(isOpenSshPrivateKey("exe1_plain")).toBe(false);
  expect(parseExeCredential(escaped)?.kind).toBe("ssh_private_key");
  expect(parseExeCredential("exe1_plain")).toEqual({ kind: "api_token", token: "exe1_plain", raw: "exe1_plain" });

  const authHeaders: string[] = [];
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: escaped,
    image: "exeuntu",
    egress: "none",
    fetcher: async (_input, init) => {
      const headers = new Headers(init?.headers);
      authHeaders.push(headers.get("authorization") ?? "");
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });
  try {
    await sandbox.exec({ language: "sh", code: "echo 1", timeoutMs: 5_000, sessionId: "sign-1" });
    await sandbox.exec({ language: "sh", code: "echo 2", timeoutMs: 5_000, sessionId: "sign-1" });
    expect(authHeaders.length).toBeGreaterThanOrEqual(4);
    expect(authHeaders[0]).toMatch(/^Bearer exe0\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    const payload = JSON.parse(Buffer.from(authHeaders[0]!.slice("Bearer exe0.".length).split(".")[0]!, "base64url").toString("utf8"));
    expect(payload.cmds).toEqual(["cp", "new", "ls", "rm", "pause", "resume", "ssh", "tag", "egress"]);
    expect(new Set(authHeaders).size).toBe(1);
  } finally {
    await sandbox.dispose?.();
  }
});

test("Tier 1 pi-env SSH transfers stageFiles, import/export archives, and runs exec without POST /exec file chunks", async () => {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-pi-tier1-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const postSshCalls: string[] = [];
  const createdConns: Connection[] = [];
  const closedCount = { value: 0 };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_tier1_tok",
    image: "exeuntu",
    egress: "none",
    sshIdentityFile: "/tmp/id_ed25519",
    sshKnownHostsFile: "/tmp/known_hosts",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        const m = /--name\s+([a-z0-9-]+)/i.exec(body);
        const vmName = m?.[1] ?? "pol-sbx-t1";
        const workspace = join(vmRoot, vmName, "workspace");
        const tmp = join(vmRoot, vmName, "tmp");
        mkdirSync(workspace, { recursive: true });
        mkdirSync(tmp, { recursive: true });
        vmDirs.set(vmName, { workspace, tmp });
        return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh ")) {
        postSshCalls.push(body);
        return new Response(JSON.stringify({ exit_code: 0 }), {
          status: 200,
          headers: { "content-type": "application/x-ndjson" },
        });
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
    createSshConnection: () => {
      const inner = new Connection({ command: [localDaemon()] });
      const wrapped = {
        info: inner.info.bind(inner),
        session: inner.session.bind(inner),
        request: async (op: string, json: Record<string, unknown>, reqOpts?: Parameters<Connection["request"]>[2]) => {
          const remap = (val: unknown) => {
            if (typeof val !== "string") return val;
            const vm = [...vmDirs.values()].at(-1);
            if (!vm) return val;
            return val
              .replaceAll("/workspace", vm.workspace)
              .replaceAll("/tmp/pol-ckpt.tar.zst", `${vm.tmp}/pol-ckpt.tar.zst`)
              .replaceAll("/tmp/pol-export-", `${vm.tmp}/pol-export-`)
              .replaceAll("/tmp/.pol-run-", `${vm.tmp}/.pol-run-`)
              .replaceAll("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${vm.tmp}`);
          };
          const mappedJson: Record<string, unknown> = { ...json };
          if ("path" in mappedJson) mappedJson.path = remap(mappedJson.path);
          if ("command" in mappedJson) mappedJson.command = remap(mappedJson.command);
          if (Array.isArray(mappedJson.argv)) mappedJson.argv = mappedJson.argv.map(remap);
          if ("cwd" in mappedJson && mappedJson.cwd !== "/") mappedJson.cwd = remap(mappedJson.cwd);
          return inner.request(op, mappedJson, reqOpts);
        },
        kill: inner.kill.bind(inner),
        async close() {
          closedCount.value += 1;
          await inner.close();
        },
      } as unknown as Connection;
      createdConns.push(wrapped);
      return wrapped;
    },
  });

  try {
    const bigDeck = randomBytes(1_200_000);
    await sandbox.stageFiles?.(
      "t1-a",
      [
        { path: "inputs/deck.pptx", bytes: bigDeck, reuseIfUnchanged: true, ensureDirs: ["inputs"] },
        { path: "inputs/notes.md", bytes: Buffer.from("hello tier 1", "utf8") },
      ],
      15_000,
    );
    const vm1 = [...vmDirs.values()][0];
    expect(vm1).toBeDefined();
    expect(readFileSync(join(vm1!.workspace, "inputs", "deck.pptx")).equals(bigDeck)).toBe(true);
    expect(readFileSync(join(vm1!.workspace, "inputs", "notes.md"), "utf8")).toBe("hello tier 1");
    expect(postSshCalls.filter((c) => c.includes("base64 -d") || c.includes("dd of="))).toHaveLength(0);

    const execBefore = postSshCalls.length;
    const res = await sandbox.exec({
      language: "js",
      code: "const fs = await import('node:fs'); console.log(fs.statSync('inputs/deck.pptx').size);",
      timeoutMs: 10_000,
      sessionId: "t1-a",
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout.trim()).toBe(String(bigDeck.byteLength));
    expect(postSshCalls.length).toBe(execBefore);

    const archive = await sandbox.exportWorkspace?.("t1-a", 15_000);
    expect(archive && archive.byteLength > 0).toBe(true);
    await sandbox.pauseSession?.("t1-a");
    expect(closedCount.value).toBe(1);

    await sandbox.importWorkspace?.("t1-b", archive!, 15_000);
    const vm2 = [...vmDirs.values()][1];
    expect(readFileSync(join(vm2!.workspace, "inputs", "deck.pptx")).equals(bigDeck)).toBe(true);
    expect(postSshCalls.filter((c) => c.includes("base64 -d") || c.includes("dd of="))).toHaveLength(0);
    expect(createdConns.length).toBe(2);
  } finally {
    await sandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 30_000);

test("Tier 2 HTTPS bridge uses VM tokens, enforces auth headers, falls back to Tier 3 on unsupported token, and revokes on close", async () => {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-tier2-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const controlCalls: string[] = [];
  const bridgeRequests: Array<{
    readonly url: string;
    readonly method: string;
    readonly auth: string | null;
    readonly secret: string | null;
  }> = [];
  let allowGenerate = true;
  let bridgeStore = new Uint8Array();
  const payload = randomBytes(180_000);
  const archive = fakeTarZst(120_000);

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_api_tok",
    image: "exeuntu",
    egress: "none",
    fetcher: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      if (url.includes(".exe.xyz:")) {
        bridgeRequests.push({
          url,
          method: init?.method ?? "GET",
          auth: headers.get("x-exedev-authorization"),
          secret: headers.get("x-pol-bridge-token"),
        });
        if (init?.method === "PUT") {
          const body = init.body;
          bridgeStore = body instanceof Uint8Array ? new Uint8Array(body) : new Uint8Array();
          return Response.json({ ok: true });
        }
        return new Response(archive, { status: 200, headers: { "content-type": "application/octet-stream" } });
      }
      const body = String(init?.body ?? "");
      controlCalls.push(body);
      if (body.startsWith("new ")) {
        const m = /--name\s+([a-z0-9-]+)/i.exec(body);
        const vmName = m?.[1] ?? "pol-sbx-t2";
        mkdirSync(join(vmRoot, vmName, "workspace"), { recursive: true });
        mkdirSync(join(vmRoot, vmName, "tmp"), { recursive: true });
        vmDirs.set(vmName, { workspace: join(vmRoot, vmName, "workspace"), tmp: join(vmRoot, vmName, "tmp") });
        return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh-key generate-api-key ")) {
        if (!allowGenerate) return new Response("forbidden", { status: 403, headers: { "x-exe-exit": "1" } });
        return Response.json({ token: "exe1_vm_scoped_tok" });
      }
      if (body.startsWith("ssh-key remove ")) {
        return new Response("removed\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh ")) {
        if (body.includes(".pol-br-")) {
          return new Response(
            JSON.stringify({ stdout: Buffer.from("4567\n").toString("base64") }) + "\n" + JSON.stringify({ exit_code: 0 }),
            {
              status: 200,
              headers: { "content-type": "application/x-ndjson" },
            },
          );
        }
        if (body.includes("sha256sum") || body.includes("mv -f") || body.includes("POL_XFER_JSON")) {
          return new Response(JSON.stringify({ exit_code: 0 }), {
            status: 200,
            headers: { "content-type": "application/x-ndjson" },
          });
        }
        return runVmCommand(body, vmDirs);
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });

  try {
    await sandbox.stageFiles?.("t2-1", [{ path: "inputs/photo.bin", bytes: payload }], 10_000);
    expect(bridgeRequests).toHaveLength(1);
    expect(bridgeRequests[0]?.method).toBe("PUT");
    expect(bridgeRequests[0]?.auth).toBe("Bearer exe1_vm_scoped_tok");
    expect(bridgeRequests[0]?.secret).toMatch(/^[a-f0-9]{64}$/);
    expect(Buffer.compare(bridgeStore, payload)).toBe(0);
    expect(controlCalls.filter((c) => c.includes("dd of=") || (c.includes(".pol-parts-") && c.includes("base64 -d > ")))).toHaveLength(0);

    const exported = await sandbox.exportWorkspace?.("t2-1", 10_000);
    expect(exported && Buffer.compare(exported, archive) === 0).toBe(true);
    expect(bridgeRequests).toHaveLength(2);
    expect(bridgeRequests[1]?.method).toBe("GET");
    expect(controlCalls.filter((c) => c.startsWith("ssh-key generate-api-key "))).toHaveLength(1);

    await sandbox.closeSession?.("t2-1");
    expect(controlCalls.some((c) => c.startsWith("ssh-key remove pol-xfer-"))).toBe(true);
  } finally {
    await sandbox.dispose?.();
  }

  allowGenerate = false;
  controlCalls.length = 0;
  bridgeRequests.length = 0;
  const fallbackSandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_scoped_no_gen",
    image: "exeuntu",
    egress: "none",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      controlCalls.push(body);
      if (body.startsWith("new ")) {
        const m = /--name\s+([a-z0-9-]+)/i.exec(body);
        const vmName = m?.[1] ?? "pol-sbx-t2f";
        mkdirSync(join(vmRoot, vmName, "workspace"), { recursive: true });
        mkdirSync(join(vmRoot, vmName, "tmp"), { recursive: true });
        vmDirs.set(vmName, { workspace: join(vmRoot, vmName, "workspace"), tmp: join(vmRoot, vmName, "tmp") });
        return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh-key generate-api-key ")) {
        return new Response("forbidden", { status: 403, headers: { "x-exe-exit": "1" } });
      }
      if (body.startsWith("ssh ")) return runVmCommand(body, vmDirs);
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });
  try {
    await fallbackSandbox.stageFiles?.("t2-fallback", [{ path: "inputs/photo.bin", bytes: payload }], 10_000);
    expect(controlCalls.filter((c) => c.startsWith("ssh-key generate-api-key "))).toHaveLength(1);
    expect(
      controlCalls.filter((c) => c.includes("dd of=") || (c.includes(".pol-parts-") && c.includes("base64 -d > "))).length,
    ).toBeGreaterThan(0);
    await fallbackSandbox.stageFiles?.("t2-fallback", [{ path: "inputs/photo2.bin", bytes: randomBytes(120_000) }], 10_000);
    expect(controlCalls.filter((c) => c.startsWith("ssh-key generate-api-key "))).toHaveLength(1);
  } finally {
    await fallbackSandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
});

test("Tier 3 uses 60KB gzipped resumable parts, resumes only missing chunks, wipes corrupt parts, and supports detached exec", async () => {
  expect(STAGE_BASE64_CHUNK_BYTES).toBe(60_000);
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-tier3-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const uploadedParts: string[] = [];
  let failPartName: string | undefined;
  let failOnPartIndex = 2;
  let corruptOnce = false;
  let pollCount = 0;

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_tier3_tok",
    image: "exeuntu",
    egress: "none",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        const m = /--name\s+([a-z0-9-]+)/i.exec(body);
        const vmName = m?.[1] ?? "pol-sbx-t3";
        mkdirSync(join(vmRoot, vmName, "workspace"), { recursive: true });
        mkdirSync(join(vmRoot, vmName, "tmp"), { recursive: true });
        vmDirs.set(vmName, { workspace: join(vmRoot, vmName, "workspace"), tmp: join(vmRoot, vmName, "tmp") });
        return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh-key ")) {
        return new Response("unsupported", { status: 403, headers: { "x-exe-exit": "1" } });
      }
      if (body.startsWith("ssh ")) {
        if (body.includes(".pol-parts-") && body.includes("base64 -d > ")) {
          const partMatch = /\.pol-parts-[0-9a-f-]+(?:\/|'%2F')(\d{6})/.exec(body);
          if (partMatch?.[1]) {
            uploadedParts.push(partMatch[1]);
            if (failOnPartIndex >= 0 && uploadedParts.length === failOnPartIndex) {
              failPartName = partMatch[1];
              failOnPartIndex = -1;
            }
            if (failPartName && partMatch[1] === failPartName) {
              return new Response("gateway timeout", { status: 500, headers: { "x-exe-exit": "1" } });
            }
          }
        }
        if (corruptOnce && body.includes("cat ") && body.includes(".pol-parts-")) {
          corruptOnce = false;
          const partDirMatch = /\/tmp\/\.pol-parts-[0-9a-f-]+/.exec(body);
          if (partDirMatch?.[0]) writeFileSync(join(partDirMatch[0], "000000"), Buffer.alloc(45_000, 7));
        }
        if (body.includes("DONE:") && body.includes("RUN")) {
          pollCount += 1;
          const out = pollCount < 2 ? "RUN\n" : "DONE:0\n";
          return new Response(JSON.stringify({ stdout: Buffer.from(out).toString("base64") }) + "\n" + JSON.stringify({ exit_code: 0 }), {
            status: 200,
            headers: { "content-type": "application/x-ndjson" },
          });
        }
        const m = /^ssh\s+([a-z0-9-]+)\s+([\s\S]+)$/i.exec(body);
        const dirs = m?.[1] ? vmDirs.get(m[1]) : undefined;
        if (dirs && m?.[2]) {
          const raw = m[2].trim().slice(1, -1).replace(/'"'"'/g, "'");
          if (raw.includes(".pol-d-") && raw.includes("base64 -d >")) {
            return new Response(JSON.stringify({ exit_code: 0 }), {
              status: 200,
              headers: { "content-type": "application/x-ndjson" },
            });
          }
          if (raw.includes("head -c ") && raw.includes(".pol-d-")) {
            const payload = raw.includes(".err") ? "" : "detached-ok\n";
            return new Response(
              JSON.stringify({ stdout: Buffer.from(payload).toString("base64") }) + "\n" + JSON.stringify({ exit_code: 0 }),
              { status: 200, headers: { "content-type": "application/x-ndjson" } },
            );
          }
          if (raw.includes("rm -rf ") && raw.includes(".pol-d-")) {
            return new Response(JSON.stringify({ exit_code: 0 }), {
              status: 200,
              headers: { "content-type": "application/x-ndjson" },
            });
          }
        }
        return runVmCommand(body, vmDirs);
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });

  try {
    const compressible = new Uint8Array(Buffer.from("Zuzalu slide text repeated.\n".repeat(4_000), "utf8"));
    await sandbox.stageFiles?.("t3-s", [{ path: "inputs/deck.txt", bytes: compressible }], 10_000);
    const vm1 = [...vmDirs.values()][0]!;
    expect(readFileSync(join(vm1.workspace, "inputs", "deck.txt")).equals(compressible)).toBe(true);

    const randomBig = new Uint8Array(randomBytes(200_000));
    await expect(sandbox.stageFiles?.("t3-s", [{ path: "inputs/big.bin", bytes: randomBig }], 10_000)).rejects.toThrow();
    const firstAttemptParts = [...uploadedParts];
    expect(firstAttemptParts.length).toBeGreaterThanOrEqual(2);
    failPartName = undefined;
    uploadedParts.length = 0;

    await sandbox.stageFiles?.("t3-s", [{ path: "inputs/big.bin", bytes: randomBig }], 10_000);
    expect(uploadedParts.length).toBeLessThan(5);
    expect(readFileSync(join(vm1.workspace, "inputs", "big.bin")).equals(randomBig)).toBe(true);

    const corruptTarget = new Uint8Array(randomBytes(140_000));
    corruptOnce = true;
    await expect(sandbox.stageFiles?.("t3-s", [{ path: "inputs/corrupt.bin", bytes: corruptTarget }], 10_000)).rejects.toThrow();
    uploadedParts.length = 0;
    await sandbox.stageFiles?.("t3-s", [{ path: "inputs/corrupt.bin", bytes: corruptTarget }], 10_000);
    expect(uploadedParts.length).toBeGreaterThanOrEqual(3);
    expect(readFileSync(join(vm1.workspace, "inputs", "corrupt.bin")).equals(corruptTarget)).toBe(true);

    const detachedRes = await sandbox.exec({
      language: "sh",
      code: "echo detached-ok",
      timeoutMs: 10_000,
      sessionId: "t3-s",
      detached: true,
    });
    expect(detachedRes.exitCode).toBe(0);
    expect(detachedRes.stdout).toBe("detached-ok\n");
    expect(pollCount).toBe(2);
  } finally {
    await sandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 20_000);

test("exeDevSandbox retries 422 host is busy on cp and classifies host is busy as capacity across all phases", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let cpCalls = 0;
  let alwaysBusy = false;
  const failures: Array<{ readonly phase: string; readonly category: string }> = [];

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_busy_tok",
    image: "exeuntu",
    baseVm: "pol-agent-base",
    egress: "none",
    onProviderFailure: (phase, category) => {
      failures.push({ phase, category });
    },
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("cp ")) {
        cpCalls += 1;
        if (alwaysBusy || cpCalls < 3) {
          return new Response("host is busy, try again in 1s", { status: 422, headers: { "x-exe-exit": "1" } });
        }
        return new Response("cloned\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh ") && alwaysBusy) {
        return new Response("host is busy, try again in 2s", { status: 422, headers: { "x-exe-exit": "1" } });
      }
      return new Response(body.startsWith("ssh ") ? '{"exit_code":0}\n' : "ok\n", {
        status: 200,
        headers: { "x-exe-exit": "0", ...(body.startsWith("ssh ") ? { "content-type": "application/x-ndjson" } : {}) },
      });
    },
  });
  try {
    const boot = sandbox.ensureSession?.("busy-ok", 15_000);
    await vi.advanceTimersByTimeAsync(2_500);
    await boot;
    expect(cpCalls).toBe(3);

    alwaysBusy = true;
    await expect(sandbox.exec({ language: "sh", code: "echo hi", timeoutMs: 5_000, sessionId: "busy-ok" })).rejects.toThrow(
      /All cloud computers are busy/,
    );
    expect(failures.at(-1)).toEqual({ phase: "command", category: "capacity" });

    cpCalls = 0;
    const failedBoot = expect(sandbox.ensureSession?.("busy-fail", 15_000)).rejects.toThrow(/All cloud computers are busy/);
    await vi.advanceTimersByTimeAsync(5_000);
    await failedBoot;
    expect(cpCalls).toBe(3);
  } finally {
    vi.useRealTimers();
    await sandbox.dispose?.();
  }
});

test("Tier 3 isolates concurrent identical-digest stageFiles part directories on a shared VM", async () => {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-t3-race-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const seenPartDirs = new Map<string, string>();
  let releaseFirstAssemble!: () => void;
  let firstAssembleArrived!: () => void;
  let firstAssembleSeen = false;
  const firstAssembleGate = new Promise<void>((resolve) => {
    releaseFirstAssemble = resolve;
  });
  const firstAssembleReady = new Promise<void>((resolve) => {
    firstAssembleArrived = resolve;
  });
  let secondDone = false;

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_race_tok",
    image: "exeuntu",
    egress: "none",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        const vmName = /--name\s+([a-z0-9-]+)/i.exec(body)?.[1] ?? "pol-sbx-race";
        mkdirSync(join(vmRoot, vmName, "workspace"), { recursive: true });
        mkdirSync(join(vmRoot, vmName, "tmp"), { recursive: true });
        vmDirs.set(vmName, { workspace: join(vmRoot, vmName, "workspace"), tmp: join(vmRoot, vmName, "tmp") });
        return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh-key ")) {
        return new Response("unsupported", { status: 403, headers: { "x-exe-exit": "1" } });
      }
      if (body.startsWith("ssh ")) {
        const vmName = /^ssh\s+([a-z0-9-]+)\s+/i.exec(body)?.[1];
        const dirs = vmName ? vmDirs.get(vmName) : undefined;
        const pdirMatch = /\/tmp\/\.pol-parts-[a-f0-9-]+/.exec(body);
        if (pdirMatch?.[0]) {
          const target = body.includes("bots/a/inputs/deck.pdf") ? "a" : body.includes("bots/b/inputs/deck.pdf") ? "b" : undefined;
          if (target) seenPartDirs.set(target, pdirMatch[0]);
        }
        const isAssemble = body.includes("cat ") && body.includes(".pol-parts-");
        if (isAssemble && body.includes("bots/a/inputs/deck.pdf") && !firstAssembleSeen) {
          firstAssembleSeen = true;
          firstAssembleArrived();
          await firstAssembleGate;
        }
        const remapped = dirs ? body.replaceAll("/tmp/.pol-parts-", `${dirs.tmp}/.pol-parts-`) : body;
        const res = runVmCommand(remapped, vmDirs);
        if (isAssemble && body.includes("bots/b/inputs/deck.pdf")) {
          secondDone = true;
          releaseFirstAssemble();
        }
        return res;
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });

  try {
    const sharedBytes = randomBytes(120_000);
    await sandbox.ensureSession?.("shared-race", 10_000);
    const taskA = sandbox.stageFiles?.("shared-race", [{ path: "bots/a/inputs/deck.pdf", bytes: sharedBytes }], 10_000);
    await firstAssembleReady;
    const taskB = sandbox.stageFiles?.("shared-race", [{ path: "bots/b/inputs/deck.pdf", bytes: sharedBytes }], 10_000);
    setTimeout(() => {
      if (!secondDone) releaseFirstAssemble();
    }, 3_000);
    await Promise.all([taskA, taskB]);
    expect(seenPartDirs.get("a")).toBeDefined();
    expect(seenPartDirs.get("b")).toBeDefined();
    expect(seenPartDirs.get("a")).not.toBe(seenPartDirs.get("b"));
    const vm = [...vmDirs.values()][0];
    if (!vm) throw new Error("expected vm");
    expect(readFileSync(join(vm.workspace, "bots/a/inputs/deck.pdf")).equals(sharedBytes)).toBe(true);
    expect(readFileSync(join(vm.workspace, "bots/b/inputs/deck.pdf")).equals(sharedBytes)).toBe(true);
  } finally {
    releaseFirstAssemble();
    await sandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 20_000);

test("Tier 3 rejects and removes symlink part files without touching symlink victims", async () => {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-t3-sym-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const victimPath = join(vmRoot, "victim.txt");
  writeFileSync(victimPath, "KEEP-INTACT", "utf8");
  let mode: "before-list" | "before-write" | "before-assemble" = "before-list";
  let injected = false;
  let capturedPartDir = "";
  let writeExitCode: number | undefined;
  let assembleExitCode: number | undefined;

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_sym_tok",
    image: "exeuntu",
    egress: "none",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        const vmName = /--name\s+([a-z0-9-]+)/i.exec(body)?.[1] ?? "pol-sbx-sym";
        mkdirSync(join(vmRoot, vmName, "workspace"), { recursive: true });
        mkdirSync(join(vmRoot, vmName, "tmp"), { recursive: true });
        vmDirs.set(vmName, { workspace: join(vmRoot, vmName, "workspace"), tmp: join(vmRoot, vmName, "tmp") });
        return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh-key ")) {
        return new Response("unsupported", { status: 403, headers: { "x-exe-exit": "1" } });
      }
      if (body.startsWith("ssh ")) {
        const vmName = /^ssh\s+([a-z0-9-]+)\s+/i.exec(body)?.[1];
        const dirs = vmName ? vmDirs.get(vmName) : undefined;
        const pdirMatch = /\/tmp\/\.pol-parts-[a-f0-9-]+/.exec(body);
        if (pdirMatch?.[0] && dirs) {
          const localPdir = pdirMatch[0].replace("/tmp/", `${dirs.tmp}/`);
          capturedPartDir = localPdir;
          if (mode === "before-list" && body.includes("mkdir -p") && !injected) {
            injected = true;
            mkdirSync(localPdir, { recursive: true });
            symlinkSync(victimPath, join(localPdir, "000000"));
            writeFileSync(join(localPdir, "stray.tmp"), "junk");
          }
          if (mode === "before-write" && body.includes("base64 -d") && body.includes("000000") && !injected) {
            injected = true;
            rmSync(join(localPdir, "000000"), { force: true });
            symlinkSync(victimPath, join(localPdir, "000000"));
          }
          if (mode === "before-assemble" && body.includes("cat ") && !injected) {
            injected = true;
            rmSync(join(localPdir, "000000"), { force: true });
            symlinkSync(victimPath, join(localPdir, "000000"));
          }
        }
        const remapped = dirs ? body.replaceAll("/tmp/.pol-parts-", `${dirs.tmp}/.pol-parts-`) : body;
        const res = runVmCommand(remapped, vmDirs);
        if (injected && mode === "before-write" && body.includes("base64 -d") && body.includes("000000")) {
          const parsed = JSON.parse((await res.clone().text()).split("\n").at(-1) ?? "{}");
          writeExitCode = parsed.exit_code;
        }
        if (injected && mode === "before-assemble" && body.includes("cat ")) {
          const parsed = JSON.parse((await res.clone().text()).split("\n").at(-1) ?? "{}");
          assembleExitCode = parsed.exit_code;
        }
        return res;
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });

  try {
    const payload = randomBytes(100_000);
    await sandbox.stageFiles?.("sym-s", [{ path: "inputs/a.bin", bytes: payload }], 10_000);
    expect(readFileSync(victimPath, "utf8")).toBe("KEEP-INTACT");
    expect(existsSync(capturedPartDir)).toBe(false);

    mode = "before-write";
    injected = false;
    await expect(sandbox.stageFiles?.("sym-s", [{ path: "inputs/b.bin", bytes: randomBytes(100_000) }], 10_000)).rejects.toThrow();
    expect(writeExitCode).toBe(1);
    expect(readFileSync(victimPath, "utf8")).toBe("KEEP-INTACT");

    mode = "before-assemble";
    injected = false;
    await expect(sandbox.stageFiles?.("sym-s", [{ path: "inputs/c.bin", bytes: randomBytes(100_000) }], 10_000)).rejects.toThrow();
    expect(assembleExitCode).toBe(1);
    expect(readFileSync(victimPath, "utf8")).toBe("KEEP-INTACT");
  } finally {
    await sandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 20_000);

test("execDetachedViaHttp fails immediately on setup error and kills grandchild processes on timeout", async () => {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-detached-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  let failSetup = true;
  let pollCalls = 0;
  let grandchildPid = 0;

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_det_tok",
    image: "exeuntu",
    egress: "none",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        const vmName = /--name\s+([a-z0-9-]+)/i.exec(body)?.[1] ?? "pol-sbx-det";
        mkdirSync(join(vmRoot, vmName, "workspace"), { recursive: true });
        mkdirSync(join(vmRoot, vmName, "tmp"), { recursive: true });
        vmDirs.set(vmName, { workspace: join(vmRoot, vmName, "workspace"), tmp: join(vmRoot, vmName, "tmp") });
        return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh-key ")) {
        return new Response("unsupported", { status: 403, headers: { "x-exe-exit": "1" } });
      }
      if (body.startsWith("ssh ")) {
        const vmName = /^ssh\s+([a-z0-9-]+)\s+/i.exec(body)?.[1];
        const dirs = vmName ? vmDirs.get(vmName) : undefined;
        if (body.includes("DONE:") && body.includes("RUN")) pollCalls += 1;
        let remapped = dirs ? body.replaceAll("/tmp/.pol-d-", `${dirs.tmp}/.pol-d-`) : body;
        if (failSetup && body.includes("base64 -d >")) {
          remapped = remapped.replace("base64 -d >", "false >");
        }
        const res = runVmCommand(remapped, vmDirs);
        if (!failSetup && body.includes("DONE:") && body.includes("RUN") && dirs) {
          const pidFile = join(dirs.workspace, "gc.pid");
          if (existsSync(pidFile)) {
            grandchildPid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10) || 0;
          }
        }
        return res;
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });

  try {
    await expect(sandbox.exec({ language: "sh", code: "echo never", timeoutMs: 800, sessionId: "det-s", detached: true })).rejects.toThrow(
      /cloud computer stopped/i,
    );
    expect(pollCalls).toBe(0);

    failSetup = false;
    pollCalls = 0;
    const cancel = new AbortController();
    const runPromise = sandbox.exec({
      language: "sh",
      code: "sleep 60 & echo $! > gc.pid; wait",
      timeoutMs: 10_000,
      signal: cancel.signal,
      sessionId: "det-s",
      detached: true,
    });
    const dirs = [...vmDirs.values()][0];
    if (!dirs) throw new Error("expected dirs");
    const pidFile = join(dirs.workspace, "gc.pid");
    for (let i = 0; i < 60 && !existsSync(pidFile); i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(existsSync(pidFile)).toBe(true);
    grandchildPid = Number.parseInt(readFileSync(pidFile, "utf8").trim(), 10) || 0;
    expect(grandchildPid).toBeGreaterThan(0);
    cancel.abort(new Error("stop detached"));
    await expect(runPromise).rejects.toThrow(/aborted|stop detached/i);
    let alive = true;
    for (let i = 0; i < 80 && alive; i++) {
      try {
        process.kill(grandchildPid, 0);
        await new Promise((resolve) => setTimeout(resolve, 25));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ESRCH") {
          alive = false;
        }
      }
    }
    if (alive) {
      try {
        process.kill(grandchildPid, "SIGKILL");
      } catch {}
    }
    expect(alive).toBe(false);
    expect(readdirSync(dirs.tmp).filter((name) => name.startsWith(".pol-d-"))).toEqual([]);
  } finally {
    await sandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 20_000);

test("shared pi-env SSH Connection stays open on non-connection-lost errors and closes only when lost", async () => {
  let closeCount = 0;
  let errorCode: "ENOENT" | "unknown" = "ENOENT";
  let lost = false;
  let shouldThrow = true;

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_conn_tok",
    image: "exeuntu",
    egress: "none",
    sshIdentityFile: "/tmp/id_ed25519",
    sshKnownHostsFile: "/tmp/known_hosts",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh ")) {
        return new Response(JSON.stringify({ exit_code: 0 }), {
          status: 200,
          headers: { "content-type": "application/x-ndjson" },
        });
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
    createSshConnection: () =>
      ({
        async info() {
          return {
            protocol: 1,
            version: "1",
            os: "linux",
            arch: "x86_64",
            home: "/home/exedev",
            tmpdir: "/tmp",
            separator: "/",
            cwd: "/workspace",
            driveCwds: {},
            pid: 1,
          };
        },
        async session() {
          return 1;
        },
        async request() {
          if (shouldThrow) {
            throw new RemoteError({ code: errorCode, message: `simulated ${errorCode}`, lost });
          }
          return { json: { exitCode: 0 }, payload: new Uint8Array(), session: 1 };
        },
        kill() {},
        async close() {
          closeCount += 1;
        },
      }) as unknown as Connection,
  });

  try {
    await sandbox.ensureSession?.("conn-s", 5_000);
    await expect(sandbox.exec({ language: "sh", code: "echo hi", timeoutMs: 5_000, sessionId: "conn-s" })).rejects.toThrow(/simulated/);
    expect(closeCount).toBe(0);

    await sandbox.stageFiles?.("conn-s", [{ path: "inputs/small.txt", bytes: Buffer.from("ok") }], 5_000);
    expect(closeCount).toBe(0);

    errorCode = "unknown";
    lost = true;
    await expect(sandbox.exec({ language: "sh", code: "echo lost", timeoutMs: 5_000, sessionId: "conn-s" })).rejects.toThrow(/simulated/);
    expect(closeCount).toBe(1);
    shouldThrow = false;
  } finally {
    await sandbox.dispose?.();
  }
});

test("Tier 2 bridge hides secret from argv, enforces O_NOFOLLOW on PUT/GET, deletes script, and cleans up on failure", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "pol-t2-sec-"));
  const targetFile = join(workDir, "target.bin");
  const victimFile = join(workDir, "victim.txt");
  const linkFile = join(workDir, "link.bin");
  writeFileSync(victimFile, "SECRET-VICTIM", "utf8");
  symlinkSync(victimFile, linkFile);

  const launchCmds: string[] = [];
  const cleanupCmds: string[] = [];
  let bridgeSecret = "";
  let bridgeMode: "normal" | "http-500" = "normal";
  let lastScriptPath = "";
  let lastPidPath = "";
  let lastPortPath = "";
  let decodedBridgeSrc = "";

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_t2sec_tok",
    image: "exeuntu",
    egress: "none",
    fetcher: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes(".exe.xyz:")) {
        bridgeSecret = new Headers(init?.headers).get("x-pol-bridge-token") ?? "";
        if (bridgeMode === "http-500") return new Response("boom", { status: 500 });
        return Response.json({ ok: true });
      }
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh-key generate-api-key ")) {
        return Response.json({ token: "exe1_vm_sec_tok" });
      }
      if (body.startsWith("ssh ")) {
        const inner = body
          .replace(/^ssh [a-z0-9-]+ '/, "")
          .slice(0, -1)
          .replace(/'"'"'/g, "'");
        if (inner.includes(".pol-br-") && inner.includes("node ")) {
          launchCmds.push(inner);
          const b64Match = /printf %s '([A-Za-z0-9+/=]+)' \| base64 -d/.exec(inner);
          if (b64Match?.[1]) {
            decodedBridgeSrc = Buffer.from(b64Match[1], "base64").toString("utf8");
          }
          const scriptMatch = /\/tmp\/\.pol-br-[a-f0-9]+\.mjs/.exec(inner);
          const pidMatch = /\/tmp\/\.pol-br-[a-f0-9]+\.pid/.exec(inner);
          const portMatch = /\/tmp\/\.pol-br-[a-f0-9]+\.port/.exec(inner);
          lastScriptPath = scriptMatch?.[0] ?? "";
          lastPidPath = pidMatch?.[0] ?? "";
          lastPortPath = portMatch?.[0] ?? "";
          return new Response(
            JSON.stringify({ stdout: Buffer.from("4567\n").toString("base64") }) + "\n" + JSON.stringify({ exit_code: 0 }),
            {
              status: 200,
              headers: { "content-type": "application/x-ndjson" },
            },
          );
        }
        if (inner.includes(".pol-br-") && inner.includes("kill -TERM")) {
          cleanupCmds.push(inner);
        }
        return new Response(JSON.stringify({ exit_code: 0 }), {
          status: 200,
          headers: { "content-type": "application/x-ndjson" },
        });
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });

  const runLocalBridge = async (mode: "PUT" | "GET", target: string, data: Buffer, auth: "user" | "token" | "wrong" = "user") => {
    const id = randomBytes(4).toString("hex");
    const scriptLocal = join(workDir, `br-${id}.mjs`);
    const pidLocal = join(workDir, `br-${id}.pid`);
    const portLocal = join(workDir, `br-${id}.port`);
    const sha = createHash("sha256").update(data).digest("hex");
    const src = decodedBridgeSrc
      .replace(/const MODE="[^"]+";/, `const MODE=${JSON.stringify(mode)};`)
      .replace(/const TARGET="[^"]+";/, `const TARGET=${JSON.stringify(target)};`)
      .replace(/const EXPECT_LEN=\d+;/, `const EXPECT_LEN=${data.byteLength};`)
      .replace(/const EXPECT_SHA="[^"]*";/, `const EXPECT_SHA=${JSON.stringify(sha)};`)
      .replace(/const PORT_FILE="[^"]+";/, `const PORT_FILE=${JSON.stringify(portLocal)};`)
      .replace(/const SCRIPT_FILE="[^"]+";/, `const SCRIPT_FILE=${JSON.stringify(scriptLocal)};`)
      .replace(/const PID_FILE="[^"]+";/, `const PID_FILE=${JSON.stringify(pidLocal)};`)
      .replace("'0.0.0.0'", "'127.0.0.1'");
    writeFileSync(scriptLocal, src, { mode: 0o600 });
    const proc = execFile(process.execPath, [scriptLocal]);
    try {
      for (let i = 0; i < 200 && !existsSync(portLocal); i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const port = readFileSync(portLocal, "utf8").trim();
      const secretMatch = /const SECRET=Buffer\.from\("([a-f0-9]+)"/.exec(decodedBridgeSrc);
      const res = await fetch(`http://127.0.0.1:${port}/xfer`, {
        method: mode,
        headers: {
          ...(auth === "user" ? { "x-exedev-userid": "u-1" } : {}),
          "x-pol-bridge-token": auth === "wrong" ? "0".repeat(64) : (secretMatch?.[1] ?? ""),
        },
        ...(mode === "PUT" ? { body: new Uint8Array(data) } : {}),
      });
      const body = await res.text();
      if (res.status !== 403) await new Promise<void>((resolve) => proc.once("exit", () => resolve()));
      return { status: res.status, body, scriptExists: existsSync(scriptLocal), pidExists: existsSync(pidLocal) };
    } finally {
      proc.kill("SIGKILL");
    }
  };

  try {
    bridgeMode = "http-500";
    await sandbox.stageFiles?.("t2s", [{ path: "inputs/fail.bin", bytes: randomBytes(120_000) }], 10_000);
    expect(launchCmds).toHaveLength(1);
    const launchCmd = launchCmds[0];
    if (!launchCmd) throw new Error("expected launchCmd");
    expect(launchCmd).not.toContain("--input-type=module -e");
    expect(launchCmd).not.toContain(bridgeSecret);
    expect(launchCmd).toContain(`node '${lastScriptPath}'`);
    expect(decodedBridgeSrc).toContain("O_NOFOLLOW");
    expect(cleanupCmds).toHaveLength(1);
    expect(cleanupCmds[0]).toContain(lastPidPath);
    expect(cleanupCmds[0]).toContain(lastPortPath);
    expect(cleanupCmds[0]).toContain(lastScriptPath);
    expect(cleanupCmds[0]).toContain("/workspace/inputs/.pol-stage-");

    const goodData = Buffer.from("verified-bridge-bytes", "utf8");
    const putLink = await runLocalBridge("PUT", linkFile, goodData);
    expect(putLink.status).toBe(422);
    expect(putLink.scriptExists).toBe(false);
    expect(putLink.pidExists).toBe(false);
    expect(readFileSync(victimFile, "utf8")).toBe("SECRET-VICTIM");

    const getLink = await runLocalBridge("GET", linkFile, Buffer.alloc(0));
    expect(getLink.status).toBe(404);
    expect(getLink.body).toBe("");
    expect(getLink.scriptExists).toBe(false);
    expect(getLink.pidExists).toBe(false);

    writeFileSync(targetFile, "", { mode: 0o600 });
    const putOk = await runLocalBridge("PUT", targetFile, goodData);
    expect(putOk.status).toBe(200);
    expect(putOk.scriptExists).toBe(false);
    expect(putOk.pidExists).toBe(false);
    expect(readFileSync(targetFile).equals(goodData)).toBe(true);
    expect(lstatSync(targetFile).isFile()).toBe(true);

    writeFileSync(targetFile, "", { mode: 0o600 });
    expect((await runLocalBridge("PUT", targetFile, goodData, "wrong")).status).toBe(403);
    expect(readFileSync(targetFile)).toHaveLength(0);
    const tokenOnly = await runLocalBridge("PUT", targetFile, goodData, "token");
    expect(tokenOnly.status).toBe(200);
    expect(readFileSync(targetFile).equals(goodData)).toBe(true);
  } finally {
    await sandbox.dispose?.();
    rmSync(workDir, { recursive: true, force: true });
  }
}, 20_000);

const okReply = (text = "ok\n") => new Response(text, { status: 200, headers: { "x-exe-exit": "0" } });
const deniedReply = () => new Response("command not allowed by token permissions", { status: 403, headers: { "x-exe-exit": "1" } });
const ndjsonReply = (stdout?: Uint8Array) =>
  new Response(
    [
      ...(stdout?.byteLength ? [JSON.stringify({ stdout: Buffer.from(stdout).toString("base64") })] : []),
      JSON.stringify({ exit_code: 0 }),
    ].join("\n"),
    { status: 200, headers: { "content-type": "application/x-ndjson" } },
  );
const partUpload = /\| base64 -d (?:\| dd of=|> \S*\/tmp\/\.pol-ckpt-)/;

function addVm(body: string, vmRoot: string, vmDirs: Map<string, { readonly workspace: string; readonly tmp: string }>) {
  const vmName = /--name\s+([a-z0-9-]+)/i.exec(body)?.[1] ?? "pol-sbx-fixture";
  const workspace = join(vmRoot, vmName, "workspace");
  const tmp = join(vmRoot, vmName, "tmp");
  mkdirSync(workspace, { recursive: true });
  mkdirSync(tmp, { recursive: true });
  vmDirs.set(vmName, { workspace, tmp });
}

test("a computer without host egress exports directly even when offered a push ticket", async () => {
  const archive = fakeTarZst(4_000);
  const bodies: string[] = [];
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_push_tok",
    image: "exeuntu",
    egress: "none",
    async fetcher(_input, init) {
      const body = String(init?.body ?? "");
      bodies.push(body);
      if (body.startsWith("ssh-key ")) return deniedReply();
      if (body.startsWith("ssh ") && body.includes("tar ") && !body.includes("pol-export-")) {
        return new Response(archive, { headers: { "x-exe-exit": "0" } });
      }
      return okReply();
    },
  });
  try {
    await sandbox.ensureSession?.("push", 5_000);
    const push = { mode: "push" as const, url: "https://gate.invalid/transfer", token: "pgx_push", takeArchive: () => undefined };
    const result = await sandbox.exportWorkspace?.("push", 5_000, undefined, undefined, push);
    expect(result && Buffer.compare(result, archive)).toBe(0);
    expect(bodies.filter((body) => body.includes("POL_XFER_JSON"))).toEqual([]);
  } finally {
    await sandbox.dispose?.();
  }
});

test("Tier 3 restore uploads parts in parallel and resumes after a timeout without resending finished parts", async () => {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-tier3-resume-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  let started = 0;
  let finished = 0;
  let active = 0;
  let peak = 0;
  let stallAfter = Number.POSITIVE_INFINITY;
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_resume_tok",
    image: "exeuntu",
    egress: "none",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        addVm(body, vmRoot, vmDirs);
        return okReply("created\n");
      }
      if (body.startsWith("ssh-key ")) return deniedReply();
      if (!body.startsWith("ssh ")) return okReply();
      if (!partUpload.test(body)) return runVmCommand(body, vmDirs);
      if (started++ >= stallAfter) {
        const signal = init?.signal;
        return new Promise<Response>((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
      }
      active++;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      const reply = runVmCommand(body, vmDirs);
      finished++;
      return reply;
    },
  });
  try {
    const source = randomBytes(600_000);
    await sandbox.stageFiles?.("resume-src", [{ path: "inputs/deck.bin", bytes: source }], 15_000);
    const archive = await sandbox.exportWorkspace?.("resume-src", 15_000);
    if (!archive) throw new Error("expected a workspace archive");
    const total = Math.ceil(archive.byteLength / ((STAGE_BASE64_CHUNK_BYTES * 3) / 4));
    expect(total).toBeGreaterThan(8);

    started = 0;
    finished = 0;
    stallAfter = 5;
    await expect(
      sandbox.importWorkspace?.("resume-dst", archive, 15_000, undefined, undefined, undefined, undefined, false, 1_500),
    ).rejects.toThrow(/timed out/);
    expect(finished).toBe(5);
    const dst = [...vmDirs.values()][1];
    if (!dst) throw new Error("expected the restore computer");
    const staging = readdirSync(dst.tmp).filter((name) => name.startsWith(".pol-ckpt-"));
    expect(staging).toHaveLength(1);
    expect(readdirSync(join(dst.tmp, staging[0] ?? ""))).toHaveLength(5);

    started = 0;
    finished = 0;
    peak = 0;
    stallAfter = Number.POSITIVE_INFINITY;
    await sandbox.importWorkspace?.("resume-dst", archive, 15_000);
    expect(finished).toBe(total - 5);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(readFileSync(join(dst.workspace, "inputs", "deck.bin")).equals(source)).toBe(true);
    expect(readdirSync(dst.tmp).filter((name) => name.startsWith(".pol-ckpt-") || name.startsWith("pol-ckpt."))).toEqual([]);
  } finally {
    await sandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
}, 30_000);

test("a stalled Tier 2 bridge falls back to Tier 3 within the restore budget", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let bridged = 0;
  const parts: string[] = [];
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_stall_tok",
    image: "exeuntu",
    egress: "none",
    fetcher: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const signal = init?.signal;
      if (url.includes(".exe.xyz:")) {
        bridged++;
        const stalled = new Promise<Response>((_, reject) =>
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
        vi.advanceTimersByTime(30_000);
        if (!signal?.aborted) vi.advanceTimersByTime(300_000);
        return stalled;
      }
      signal?.throwIfAborted();
      const body = String(init?.body ?? "");
      if (body.startsWith("ssh-key generate-api-key ")) return Response.json({ token: "exe1_vm_stall" });
      if (!body.startsWith("ssh ")) return okReply();
      if (body.includes(".pol-br-") && body.includes("node ")) return ndjsonReply(Buffer.from("4567\n"));
      if (/\| base64 -d (?:\| dd of=|> )/.test(body)) parts.push(body);
      return ndjsonReply();
    },
  });
  try {
    await sandbox.importWorkspace?.("stall", randomBytes(100_000), 5_000, undefined, false, undefined, undefined, false, 300_000);
    expect(bridged).toBe(1);
    expect(parts.length).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
    await sandbox.dispose?.();
  }
});

test("Tier 1 SSH uses a stable host-key alias and the packaged daemon, and a failed connection falls back to Tier 3", async () => {
  const connects: SshConnectOptions[] = [];
  const failures: string[] = [];
  const parts: string[] = [];
  const archive = fakeTarZst(2_000);
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_tier1_fallback",
    image: "exeuntu",
    egress: "none",
    sshIdentityFile: "/tmp/id_ed25519",
    sshKnownHostsFile: "/tmp/known_hosts",
    onProviderFailure: (phase, category) => failures.push(`${phase}:${category}`),
    createSshConnection: (connectOpts) => {
      connects.push(connectOpts);
      return new Connection({ command: [join(tmpdir(), "pol-missing-pi-env-daemon")] });
    },
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("ssh-key ")) return deniedReply();
      if (!body.startsWith("ssh ")) return okReply();
      if (/\| base64 -d (?:\| dd of=|> )/.test(body)) parts.push(body);
      if (body.includes("tar ") && !body.includes("pol-export-")) return ndjsonReply(archive);
      return ndjsonReply();
    },
  });
  try {
    await sandbox.importWorkspace?.("t1-fallback", archive, 10_000);
    await sandbox.importWorkspace?.("t1-fallback", archive, 10_000);
    const exported = await sandbox.exportWorkspace?.("t1-fallback", 10_000);
    expect(exported && Buffer.compare(exported, archive)).toBe(0);
    expect(connects.length).toBeGreaterThan(0);
    for (const connectOpts of connects) {
      expect(connectOpts.hostKeyAlias).toBe("pol-sbx.exe.xyz");
      expect(connectOpts.binary).toBeUndefined();
    }
    expect(parts).toHaveLength(2);
    expect(failures.filter((entry) => entry.startsWith("ssh:"))).toHaveLength(1);
  } finally {
    await sandbox.dispose?.();
  }
});

test("checkpoint exports leave transfer staging files behind", async () => {
  const vmRoot = mkdtempSync(join(tmpdir(), "pol-export-temps-"));
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_temps_tok",
    image: "exeuntu",
    egress: "none",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        addVm(body, vmRoot, vmDirs);
        return okReply("created\n");
      }
      if (body.startsWith("ssh-key ")) return deniedReply();
      if (body.startsWith("ssh ")) return runVmCommand(body, vmDirs);
      return okReply();
    },
  });
  try {
    await sandbox.stageFiles?.("temps", [{ path: "inputs/deck.pdf", bytes: Buffer.from("deck") }], 10_000);
    const vm = [...vmDirs.values()][0];
    if (!vm) throw new Error("expected a computer");
    writeFileSync(join(vm.workspace, "inputs", ".pol-stage-5f0c8e.gz"), "partial upload");
    mkdirSync(join(vm.workspace, ".pol-parts-0123456789abcdef0123456789abcdef"));
    writeFileSync(join(vm.workspace, ".pol-parts-0123456789abcdef0123456789abcdef", "000000"), "part");
    mkdirSync(join(vm.workspace, "bots", ".pol-ckpt-0123456789abcdef0123456789abcdef"), { recursive: true });
    writeFileSync(join(vm.workspace, "bots", ".pol-ckpt-0123456789abcdef0123456789abcdef", "000000"), "part");
    const archive = await sandbox.exportWorkspace?.("temps", 10_000);
    if (!archive) throw new Error("expected a workspace archive");
    const listing = spawnSync("tar", ["-tf", "-"], { input: zstdDecompressSync(archive) }).stdout.toString("utf8");
    expect(listing).toContain("inputs/deck.pdf");
    expect(listing).not.toMatch(/\.pol-(?:stage|parts|ckpt)-/);
  } finally {
    await sandbox.dispose?.();
    rmSync(vmRoot, { recursive: true, force: true });
  }
});
