import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { Cid, RAW } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import {
  buildVmTransferCommand,
  executeWorkspacePull,
  executeWorkspacePush,
  MAX_WORKSPACE_ARCHIVE_ENTRIES,
  MAX_WORKSPACE_TRANSFER_BYTES,
  parseVmTransferCommand,
  scopeBotWorkspaceArchive,
  WorkspaceTransferServer,
} from "../src/workspace-transfer.ts";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function runShell(cmd: string): Promise<{ readonly status: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("sh", ["-c", cmd], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function buildTarHeader(name: string, mode: number, size: number, typeflag: string, linkname = ""): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, 100, "utf8");
  const writeOctal = (offset: number, width: number, val: number) => {
    const digits = Math.max(0, Math.floor(val))
      .toString(8)
      .padStart(width - 1, "0");
    header.write(digits.slice(-(width - 1)), offset, width - 1, "ascii");
    header[offset + width - 1] = 0;
  };
  writeOctal(100, 8, mode & 0o7777);
  writeOctal(108, 8, 0);
  writeOctal(116, 8, 0);
  writeOctal(124, 12, size);
  writeOctal(136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = typeflag.charCodeAt(0);
  if (linkname) header.write(linkname, 157, 100, "utf8");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i] ?? 0;
  header.write(sum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

interface SyntheticTarEntry {
  readonly name: string;
  readonly mode?: number;
  readonly typeflag?: string;
  readonly linkname?: string;
  readonly data?: string | Uint8Array;
}

function makeArchive(entries: readonly SyntheticTarEntry[]): Uint8Array {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const payload = entry.data ? Buffer.from(entry.data) : Buffer.alloc(0);
    chunks.push(buildTarHeader(entry.name, entry.mode ?? 0o644, payload.length, entry.typeflag ?? "0", entry.linkname ?? ""));
    if (payload.length > 0) {
      chunks.push(payload);
      const pad = (512 - (payload.length % 512)) % 512;
      if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return new Uint8Array(zstdCompressSync(Buffer.concat(chunks)));
}

test("host push, bot archive scoping, and pull roundtrip files, symlinks, and externalized CID blobs while excluding caches", async () => {
  const root = tempDir("pol-xfer-host-");
  const blobs = new Map<string, Uint8Array>();
  const gateUrl = "https://gate.test/.well-known/pol-agent-gate";
  const server = new WorkspaceTransferServer({
    keepBlob(bytes) {
      const cid = Cid.of(RAW, bytes).toString();
      blobs.set(cid, new Uint8Array(bytes));
      return { cid, size: bytes.byteLength };
    },
  });

  const customFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const blobMatch = /\/transfer\/blob\/([^/?#]+)$/.exec(url);
    if (blobMatch && (!init?.method || init.method === "GET")) {
      const found = blobs.get(decodeURIComponent(blobMatch[1] ?? ""));
      if (found) return new Response(Buffer.from(found), { status: 200 });
    }
    return server.handle(new Request(url, init));
  };

  const src = join(root, "src");
  mkdirSync(join(src, "bots", "alpha", "sub"), { recursive: true });
  mkdirSync(join(src, "bots", "beta"), { recursive: true });
  mkdirSync(join(src, "shared"), { recursive: true });
  mkdirSync(join(src, "node_modules", "pkg"), { recursive: true });
  mkdirSync(join(src, "tagged-cache"), { recursive: true });
  mkdirSync(join(src, ".pol"), { recursive: true });

  const largeBytes = new Uint8Array(randomBytes(80_000));
  writeFileSync(join(src, "bots", "alpha", "sub", "note.txt"), "alpha note");
  writeFileSync(join(src, "bots", "alpha", "asset.bin"), largeBytes);
  symlinkSync("sub/note.txt", join(src, "bots", "alpha", "note-link.txt"));
  writeFileSync(join(src, "bots", "beta", "secret.txt"), "beta only");
  writeFileSync(join(src, "shared", "common.txt"), "team shared");
  writeFileSync(join(src, "node_modules", "pkg", "index.js"), "ignored");
  writeFileSync(join(src, "tagged-cache", "CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
  writeFileSync(join(src, "tagged-cache", "artifact.bin"), "ignored");
  writeFileSync(join(src, ".pol", "plugins.json"), "{}");
  writeFileSync(join(src, "noisy.log"), "ignored");

  const pushTicket = server.issueWorkspacePush({ jobId: "j1", asker: "did:zu:a", owner: "did:zu:a", gateUrl });
  await executeWorkspacePush(src, pushTicket, customFetch);
  const fullArchive = pushTicket.takeArchive();
  expect(fullArchive).toBeDefined();
  if (!fullArchive) throw new Error("missing pushed archive");
  expect(fullArchive.byteLength).toBeLessThan(largeBytes.byteLength);
  expect(blobs.size).toBe(1);

  const dst = join(root, "dst");
  const pullTicket = server.issueWorkspacePull({
    jobId: "j2",
    asker: "did:zu:a",
    owner: "did:zu:a",
    archive: fullArchive,
    gateUrl,
  });
  await executeWorkspacePull(dst, join(root, "tmp"), pullTicket, customFetch);
  expect(readFileSync(join(dst, "bots", "alpha", "sub", "note.txt"), "utf8")).toBe("alpha note");
  expect(readlinkSync(join(dst, "bots", "alpha", "note-link.txt"))).toBe("sub/note.txt");
  expect(Buffer.compare(readFileSync(join(dst, "bots", "alpha", "asset.bin")), Buffer.from(largeBytes))).toBe(0);
  expect(lstatSync(join(dst, "node_modules"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(dst, "tagged-cache"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(dst, ".pol", "plugins.json"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(dst, "noisy.log"), { throwIfNoEntry: false })).toBeUndefined();

  const scopedArchive = scopeBotWorkspaceArchive(fullArchive, "bots/alpha");
  const scopedDst = join(root, "scoped-dst");
  const scopedPull = server.issueWorkspacePull({
    jobId: "j3",
    asker: "did:zu:a",
    owner: "did:zu:a",
    archive: scopedArchive,
    gateUrl,
  });
  await executeWorkspacePull(scopedDst, join(root, "tmp"), scopedPull, customFetch);
  expect(readFileSync(join(scopedDst, "sub", "note.txt"), "utf8")).toBe("alpha note");
  expect(Buffer.compare(readFileSync(join(scopedDst, "asset.bin")), Buffer.from(largeBytes))).toBe(0);
  expect(lstatSync(join(scopedDst, "bots"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(scopedDst, "shared"), { throwIfNoEntry: false })).toBeUndefined();

  server.revokeJob("j3");
  await expect(executeWorkspacePull(join(root, "revoked"), join(root, "tmp"), scopedPull, customFetch)).rejects.toThrow(/401/);
});

test("rejects tar path traversal, symlink chains, hardlink escapes, PAX overrides, and entry/byte limits", async () => {
  const root = tempDir("pol-xfer-sec-");
  const server = new WorkspaceTransferServer();
  const gateUrl = "https://gate.test/.well-known/pol-agent-gate";
  const gateFetch: typeof fetch = (input, init) => server.handle(new Request(String(input), init));

  const tooManyEntries: SyntheticTarEntry[] = [];
  for (let i = 0; i <= MAX_WORKSPACE_ARCHIVE_ENTRIES; i++) {
    tooManyEntries.push({ name: `f-${i}.txt` });
  }

  const badArchives: ReadonlyArray<readonly [string, Uint8Array]> = [
    ["dotdot escape", makeArchive([{ name: "../pwn.txt", data: "evil" }])],
    ["mid-path dotdot", makeArchive([{ name: "sub/../../pwn.txt", data: "evil" }])],
    ["normalized dotdot segment", makeArchive([{ name: "sub/../pwn.txt", data: "evil" }])],
    ["absolute path", makeArchive([{ name: "/etc/passwd", data: "evil" }])],
    ["absolute symlink", makeArchive([{ name: "sym", typeflag: "2", linkname: "/etc/passwd" }])],
    ["relative escaping symlink", makeArchive([{ name: "a/sym", typeflag: "2", linkname: "../../etc/passwd" }])],
    [
      "chained multi-hop symlink escape",
      makeArchive([
        { name: "sub", typeflag: "5", mode: 0o755 },
        { name: "sub/up", typeflag: "2", linkname: ".." },
        { name: "escape", typeflag: "2", linkname: "sub/up/../../etc/passwd" },
      ]),
    ],
    [
      "symlink cycle",
      makeArchive([
        { name: "a", typeflag: "2", linkname: "b" },
        { name: "b", typeflag: "2", linkname: "a" },
      ]),
    ],
    [
      "in-order symlink directory traversal",
      makeArchive([
        { name: "dir", typeflag: "5", mode: 0o755 },
        { name: "link", typeflag: "2", linkname: "dir" },
        { name: "link/inside.txt", data: "bad" },
      ]),
    ],
    [
      "out-of-order symlink directory traversal",
      makeArchive([
        { name: "link/inside.txt", data: "bad" },
        { name: "dir", typeflag: "5", mode: 0o755 },
        { name: "link", typeflag: "2", linkname: "dir" },
      ]),
    ],
    ["escaping hardlink", makeArchive([{ name: "hard", typeflag: "1", linkname: "../outside.txt" }])],
    ["missing-target hardlink", makeArchive([{ name: "hard", typeflag: "1", linkname: "missing.txt" }])],
    ["FIFO special entry", makeArchive([{ name: "fifo", typeflag: "6" }])],
    [
      "global PAX path override",
      makeArchive([
        { name: "PaxHeader", typeflag: "g", data: "17 path=/tmp/evil\n" },
        { name: "safe.txt", data: "evil" },
      ]),
    ],
    ["excessive archive entry count", makeArchive(tooManyEntries)],
  ];

  const ws = join(root, "ws");
  mkdirSync(ws, { recursive: true });
  writeFileSync(join(ws, "sentinel.txt"), "safe");

  for (const [label, archive] of badArchives) {
    const ticket = server.issueWorkspacePull({ jobId: `bad-${label}`, asker: "did:zu:a", owner: "did:zu:a", archive, gateUrl });
    await expect(executeWorkspacePull(ws, join(root, "tmp"), ticket, gateFetch), label).rejects.toThrow();
    expect(readFileSync(join(ws, "sentinel.txt"), "utf8")).toBe("safe");
    expect(() => scopeBotWorkspaceArchive(archive, "bots/b1"), label).toThrow();
  }

  const pushTicket = server.issueWorkspacePush({ jobId: "oversize", asker: "did:zu:a", owner: "did:zu:a", gateUrl });
  const oversizeRes = await server.handle(
    new Request(`${pushTicket.url}/archive`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${pushTicket.token}`,
        "content-type": "application/octet-stream",
        "content-length": String(MAX_WORKSPACE_TRANSFER_BYTES + 1),
        "x-pol-sha256": "0".repeat(64),
      },
      body: new Uint8Array([1]),
    }),
  );
  expect(oversizeRes.status).toBe(413);
});

test("VM transfer command roundtrips push and pull over live HTTP and rejects malicious archives in subprocess", async () => {
  const root = tempDir("pol-xfer-vm-");
  const server = new WorkspaceTransferServer();

  const parsedCmd = parseVmTransferCommand(
    buildVmTransferCommand({
      mode: "pull",
      url: "http://127.0.0.1:9999/pol-agent-gate/transfer",
      token: "pgx_tok'en",
      expectedSha256: "a".repeat(64),
      targetSubdir: "bots/alpha",
    }),
  );
  expect(parsedCmd).toEqual({
    mode: "pull",
    url: "http://127.0.0.1:9999/pol-agent-gate/transfer",
    token: "pgx_tok'en",
    expectedSha256: "a".repeat(64),
    targetSubdir: "bots/alpha",
  });

  const httpSrv = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
    }
    const webRes = await server.handle(
      new Request(`http://${req.headers.host ?? "127.0.0.1"}${req.url ?? "/"}`, {
        method: req.method ?? "GET",
        headers,
        ...(req.method !== "GET" && req.method !== "HEAD" ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
    res.statusCode = webRes.status;
    webRes.headers.forEach((v, k) => {
      res.setHeader(k, v);
    });
    res.end(Buffer.from(await webRes.arrayBuffer()));
  });
  await new Promise<void>((resolve) => httpSrv.listen(0, "127.0.0.1", () => resolve()));
  cleanups.push(async () => {
    httpSrv.closeAllConnections?.();
    await new Promise<void>((resolve) => httpSrv.close(() => resolve()));
  });
  const addr = httpSrv.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const liveGateUrl = `http://127.0.0.1:${port}/pol-agent-gate`;

  const pushSrc = join(root, "vm-src");
  mkdirSync(join(pushSrc, "cached-dir"), { recursive: true });
  writeFileSync(join(pushSrc, "cached-dir", "CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
  writeFileSync(join(pushSrc, "cached-dir", "junk.bin"), "junk");
  mkdirSync(join(pushSrc, "node_modules", "pkg"), { recursive: true });
  writeFileSync(join(pushSrc, "node_modules", "pkg", "index.js"), "x");
  mkdirSync(join(pushSrc, ".pol"), { recursive: true });
  writeFileSync(join(pushSrc, ".pol", "plugins.json"), "{}");
  writeFileSync(join(pushSrc, "debug.log"), "noisy");
  writeFileSync(join(pushSrc, "keep.txt"), "hello from vm");
  symlinkSync("keep.txt", join(pushSrc, "keep-link.txt"));

  const vmPush = server.issueWorkspacePush({ jobId: "vm-push", asker: "did:zu:a", owner: "did:zu:a", gateUrl: liveGateUrl });
  const pushCmd = buildVmTransferCommand(vmPush)
    .replace("POL_XFER_WS=/workspace", `POL_XFER_WS=${pushSrc}`)
    .replace("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${join(root, "tmp")}`);
  const pushOut = await runShell(pushCmd);
  expect(pushOut.status, pushOut.stderr).toBe(0);

  const pushedArchive = vmPush.takeArchive();
  expect(pushedArchive?.byteLength).toBeGreaterThan(0);
  if (!pushedArchive) throw new Error("expected VM pushed archive");

  const vmDst = join(root, "vm-dst");
  const vmPull = server.issueWorkspacePull({
    jobId: "vm-pull",
    asker: "did:zu:a",
    owner: "did:zu:a",
    archive: pushedArchive,
    gateUrl: liveGateUrl,
  });
  const pullCmd = buildVmTransferCommand(vmPull)
    .replace("POL_XFER_WS=/workspace", `POL_XFER_WS=${vmDst}`)
    .replace("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${join(root, "tmp")}`);
  const pullOut = await runShell(pullCmd);
  expect(pullOut.status, pullOut.stderr).toBe(0);
  expect(readFileSync(join(vmDst, "keep.txt"), "utf8")).toBe("hello from vm");
  expect(readlinkSync(join(vmDst, "keep-link.txt"))).toBe("keep.txt");
  expect(lstatSync(join(vmDst, "cached-dir"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(vmDst, "node_modules"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(vmDst, ".pol", "plugins.json"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(vmDst, "debug.log"), { throwIfNoEntry: false })).toBeUndefined();

  const badChain = makeArchive([
    { name: "sub", typeflag: "5", mode: 0o755 },
    { name: "sub/up", typeflag: "2", linkname: ".." },
    { name: "escape", typeflag: "2", linkname: "sub/up/../../etc/passwd" },
  ]);
  const badPull = server.issueWorkspacePull({
    jobId: "vm-bad",
    asker: "did:zu:a",
    owner: "did:zu:a",
    archive: badChain,
    gateUrl: liveGateUrl,
  });
  const badCmd = buildVmTransferCommand(badPull)
    .replace("POL_XFER_WS=/workspace", `POL_XFER_WS=${vmDst}`)
    .replace("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${join(root, "tmp")}`);
  const badOut = await runShell(badCmd);
  expect(badOut.status).not.toBe(0);
  expect(readFileSync(join(vmDst, "keep.txt"), "utf8")).toBe("hello from vm");
});
