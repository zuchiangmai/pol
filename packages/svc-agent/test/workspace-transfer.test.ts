import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { Storage } from "@pol/host";
import { Cid, RAW } from "@pol/zu";
import { CACHE_DIRECTORY_SIGNATURE, MAX_CACHE_DIRECTORY_TAG_BYTES } from "rakazo-computer";
import { afterEach, expect, test } from "vitest";
import { EXPORT_WORKSPACE_SH } from "../src/sandbox.ts";
import { packTarDirectory } from "../src/testing.ts";
import {
  buildVmTransferCommand,
  executeWorkspacePull,
  executeWorkspacePush,
  isExcludedWorkspaceArchivePath,
  MAX_WORKSPACE_ARCHIVE_ENTRIES,
  MAX_WORKSPACE_TRANSFER_BYTES,
  parseVmTransferCommand,
  scopeBotWorkspaceArchive,
  sha256HexOf,
  transferTimeout,
  WorkspaceTransferServer,
} from "../src/workspace-transfer.ts";

test("workspace transfers count actual checkpoint bytes up to the shared ten-minute limit", () => {
  expect(transferTimeout(0, 120_000)).toBe(120_000);
  expect(transferTimeout(131_072, 120_000)).toBe(121_000);
  expect(transferTimeout(131_073, 120_000)).toBe(122_000);
  expect(transferTimeout(42_063_316, 120_000)).toBe(441_000);
  expect(transferTimeout(45_661_576, 120_000)).toBe(469_000);
  expect(transferTimeout(80 * 1024 * 1024, 120_000)).toBe(600_000);
  expect(transferTimeout(45_661_576, 580_000)).toBe(600_000);
  expect(transferTimeout(45_661_576, 720_000)).toBe(600_000);
});

test("checkpoint archives skip transfer staging files at any depth", () => {
  for (const path of [
    "inputs/.pol-stage-7d3f0a.gz",
    "./bots/.task-ag_0123456789abcdef/inputs/.pol-stage-0b1c",
    ".pol-parts-0123456789abcdef0123456789abcdef/000001",
    "bots/editor/.pol-ckpt-0123456789abcdef0123456789abcdef",
  ]) {
    expect(isExcludedWorkspaceArchivePath(path, false)).toBe(true);
  }
  expect(isExcludedWorkspaceArchivePath("inputs/pol-stage-notes.md", false)).toBe(false);
  expect(isExcludedWorkspaceArchivePath("inputs/deck.pdf", false)).toBe(false);
});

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

interface RawTarHeaderOptions {
  readonly name: string;
  readonly mode?: number;
  readonly size?: number;
  readonly typeflag?: string;
  readonly linkname?: string;
  readonly prefix?: string;
  readonly magicBytes?: Uint8Array;
  readonly mutateHeader?: (header: Buffer) => void;
}

function finalizeTarChecksum(header: Buffer): Buffer {
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += header[i] ?? 0;
  header.write(sum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function buildTarHeader(
  name: string,
  mode: number,
  size: number,
  typeflag: string,
  linkname = "",
  extra?: Omit<RawTarHeaderOptions, "name" | "mode" | "size" | "typeflag" | "linkname">,
): Buffer {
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
  header[156] = typeflag.charCodeAt(0);
  if (linkname) header.write(linkname, 157, 100, "utf8");
  if (extra?.magicBytes) {
    Buffer.from(extra.magicBytes).copy(header, 257, 0, Math.min(8, extra.magicBytes.byteLength));
  } else {
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
  }
  if (extra?.prefix) header.write(extra.prefix, 345, 155, "utf8");
  extra?.mutateHeader?.(header);
  return finalizeTarChecksum(header);
}

function makePaxRecord(kv: string | Uint8Array): Buffer {
  const body = typeof kv === "string" ? Buffer.from(`${kv}\n`, "utf8") : Buffer.concat([Buffer.from(kv), Buffer.from("\n")]);
  const digits = String(body.byteLength + 2).length;
  let total = digits + 1 + body.byteLength;
  if (String(total).length !== digits) {
    total += 1;
  }
  return Buffer.concat([Buffer.from(`${total} `, "ascii"), body]);
}

interface SyntheticTarEntry {
  readonly name: string;
  readonly mode?: number;
  readonly sizeOverride?: number;
  readonly typeflag?: string;
  readonly linkname?: string;
  readonly prefix?: string;
  readonly magicBytes?: Uint8Array;
  readonly mutateHeader?: (header: Buffer) => void;
  readonly data?: string | Uint8Array;
}

function makeArchive(entries: readonly SyntheticTarEntry[]): Uint8Array {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const payload = entry.data ? Buffer.from(entry.data) : Buffer.alloc(0);
    chunks.push(
      buildTarHeader(entry.name, entry.mode ?? 0o644, entry.sizeOverride ?? payload.length, entry.typeflag ?? "0", entry.linkname ?? "", {
        ...(entry.prefix !== undefined ? { prefix: entry.prefix } : {}),
        ...(entry.magicBytes !== undefined ? { magicBytes: entry.magicBytes } : {}),
        ...(entry.mutateHeader !== undefined ? { mutateHeader: entry.mutateHeader } : {}),
      }),
    );
    if (payload.length > 0) {
      chunks.push(payload);
      const pad = (512 - (payload.length % 512)) % 512;
      if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return new Uint8Array(zstdCompressSync(Buffer.concat(chunks)));
}

test("the offline VM command restores only the selected assistant, preserving sibling changes and local conflicts", async () => {
  const root = tempDir("pol-offline-merge-");
  const storage = new Storage(root);
  cleanups.push(() => storage.close());
  const server = new WorkspaceTransferServer({ storage });
  const owner = { jobId: "restore", asker: "alice", owner: "alice" };
  const src = join(root, "source");
  mkdirSync(src);
  const bytes = randomBytes(85_000);
  writeFileSync(join(src, "large.bin"), bytes, { mode: 0o600 });
  writeFileSync(join(src, "history.txt"), "earlier");
  const push = server.issueWorkspacePush({ ...owner, gateUrl: "https://gate.test" });
  await executeWorkspacePush(src, push, async (input, init) => server.handle(new Request(input, init)));
  const archive = push.takeArchive();
  if (!archive || archive.length >= bytes.length) throw new Error("Expected externalized workspace file");
  const packed = await server.issueWorkspacePull({ ...owner, archive }).forDisk();
  const file = `pol-ckpt.tar.zst.${randomUUID()}`;
  writeFileSync(join(root, file), packed);
  const dst = join(root, "workspace");
  for (const name of ["alpha", "beta"]) {
    mkdirSync(join(dst, "bots", name), { recursive: true });
    writeFileSync(join(dst, "bots", name, "history.txt"), "later");
  }
  const command = buildVmTransferCommand({
    mode: "disk",
    file,
    expectedSha256: sha256HexOf(packed),
    targetSubdir: "bots/alpha",
    merge: true,
  })
    .replace("POL_XFER_WS=/workspace", `POL_XFER_WS=${dst}`)
    .replace("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${root}`);
  const result = await runShell(command);
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(dst, "bots/alpha/large.bin")).equals(bytes)).toBe(true);
  expect(lstatSync(join(dst, "bots/alpha/large.bin")).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(dst, "bots/alpha/history.txt"), "utf8")).toBe("later");
  expect(readFileSync(join(dst, "bots/beta/history.txt"), "utf8")).toBe("later");
  expect(lstatSync(join(dst, "bots/beta/large.bin"), { throwIfNoEntry: false })).toBeUndefined();
});

test("disk imports enforce aggregate CID sizes and counts before looking up any blob", async () => {
  const server = new WorkspaceTransferServer();
  const cid = Cid.of(RAW, new Uint8Array([1]));
  const ref = { cid: cid.toString(), sha256: Buffer.from(cid.digest).toString("hex"), path: "file.bin", size: 1 };
  const issue = (files: (typeof ref)[]) =>
    server.issueWorkspacePull({
      jobId: "restore",
      asker: "alice",
      owner: "alice",
      archive: makeArchive([{ name: ".pol/cid-files.json", data: JSON.stringify({ v: 1, files }) }]),
    });
  await expect(issue([{ ...ref, size: MAX_WORKSPACE_TRANSFER_BYTES }]).forDisk()).rejects.toThrow(/transfer limits/);
  await expect(
    issue(Array.from({ length: MAX_WORKSPACE_ARCHIVE_ENTRIES }, (_, i) => ({ ...ref, path: String(i) }))).forDisk(),
  ).rejects.toThrow(/transfer limits/);
  const ticket = issue([ref]);
  await expect(ticket.forDisk()).rejects.toThrow(/blob not found/);
  server.revokeToken(ticket.token);
  await expect(ticket.forDisk()).rejects.toThrow(/expired/);
});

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
  mkdirSync(join(src, ".browser-profiles", "p1", "Cache"), { recursive: true });
  mkdirSync(join(src, "go", "pkg", "mod", "example.com"), { recursive: true });
  mkdirSync(join(src, "bots", "alpha", ".pol"), { recursive: true });
  mkdirSync(join(src, "tagged-cache"), { recursive: true });
  mkdirSync(join(src, ".pol"), { recursive: true });

  const largeBytes = new Uint8Array(randomBytes(80_000));
  writeFileSync(join(src, "bots", "alpha", "sub", "note.txt"), "alpha note");
  writeFileSync(join(src, "bots", "alpha", "asset.bin"), largeBytes);
  symlinkSync("sub/note.txt", join(src, "bots", "alpha", "note-link.txt"));
  writeFileSync(join(src, "bots", "beta", "secret.txt"), "beta only");
  writeFileSync(join(src, "shared", "common.txt"), "team shared");
  writeFileSync(join(src, "node_modules", "pkg", "index.js"), "ignored");
  writeFileSync(join(src, ".browser-profiles", "p1", "Cache", "data_0"), "ignored");
  writeFileSync(join(src, ".browser-profiles", "p1", "SingletonLock"), "ignored");
  writeFileSync(join(src, ".browser-profiles", "p1", "Preferences"), "kept");
  writeFileSync(join(src, "go", "pkg", "mod", "example.com", "a.go"), "ignored");
  writeFileSync(join(src, "bots", "alpha", ".pol", "plugins.json"), "{}");
  writeFileSync(join(src, "tagged-cache", "CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n");
  symlinkSync("alpha", join(src, "bots", "alias"));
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
  expect(lstatSync(join(dst, ".browser-profiles", "p1", "Cache"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(dst, ".browser-profiles", "p1", "SingletonLock"), { throwIfNoEntry: false })).toBeUndefined();
  expect(readFileSync(join(dst, ".browser-profiles", "p1", "Preferences"), "utf8")).toBe("kept");
  expect(lstatSync(join(dst, "go", "pkg", "mod"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(dst, "bots", "alpha", ".pol", "plugins.json"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(dst, "tagged-cache"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(dst, ".pol", "plugins.json"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(dst, "noisy.log"), { throwIfNoEntry: false })).toBeUndefined();

  for (const invalid of ["", ".", "bots/.", "bots/../alpha", "bots/alias"]) {
    expect(() => scopeBotWorkspaceArchive(fullArchive, invalid)).toThrow();
  }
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
      "OLDGNU_MAGIC prefix confusion symlink escape",
      makeArchive([
        {
          name: "sym",
          mode: 0o777,
          typeflag: "2",
          linkname: "../../etc/passwd",
          magicBytes: Buffer.from("ustar  \0", "ascii"),
          prefix: "a/b/c",
        },
      ]),
    ],
    [
      "OLDGNU_MAGIC sparse isextended smuggle",
      makeArchive([
        {
          name: "safe.txt",
          magicBytes: Buffer.from("ustar  \0", "ascii"),
          mutateHeader: (h) => {
            h[482] = 1;
          },
          data: "evil",
        },
      ]),
    ],
    [
      "OLDGNU_MAGIC non-zero sparse descriptor",
      makeArchive([
        {
          name: "safe.txt",
          magicBytes: Buffer.from("ustar  \0", "ascii"),
          mutateHeader: (h) => {
            h[386] = 0x31;
          },
          data: "evil",
        },
      ]),
    ],
    [
      "unrecognized tar header magic",
      makeArchive([
        {
          name: "safe.txt",
          magicBytes: Buffer.from("ustar99\0", "ascii"),
          data: "evil",
        },
      ]),
    ],
    [
      "star-style ustar trailer differential",
      makeArchive([
        {
          name: "safe.txt",
          mutateHeader: (h) => {
            h.write("tar\0", 508, 4, "ascii");
          },
          data: "evil",
        },
      ]),
    ],
    [
      "PAX GNU.sparse.name path override",
      makeArchive([
        { name: "PaxHeader/safe.txt", typeflag: "x", data: makePaxRecord("GNU.sparse.name=/tmp/pwned") },
        { name: "safe.txt", data: "evil" },
      ]),
    ],
    [
      "PAX GNU.sparse.name cross-bot archive scoping bypass",
      makeArchive([
        { name: "PaxHeader/note.txt", typeflag: "x", data: makePaxRecord("GNU.sparse.name=bots/beta/secret.txt") },
        { name: "note.txt", data: "BETA_PRIVATE_SECRET" },
      ]),
    ],
    [
      "PAX GNU.sparse.name symlink directory traversal bypass",
      makeArchive([
        { name: "sub", typeflag: "5", mode: 0o755 },
        { name: "link", typeflag: "2", linkname: "sub" },
        { name: "PaxHeader/safe.txt", typeflag: "x", data: makePaxRecord("GNU.sparse.name=link/smuggled.txt") },
        { name: "safe.txt", data: "smuggled" },
      ]),
    ],
    [
      "PAX empty path= unset fallback to escaping ustar name",
      makeArchive([
        { name: "PaxHeader/x", typeflag: "x", data: makePaxRecord("path=") },
        { name: "../escaped-dir", typeflag: "5", mode: 0o755 },
      ]),
    ],
    [
      "PAX empty path= unset hiding bots root directory",
      makeArchive([
        { name: "PaxHeader/x", typeflag: "x", data: makePaxRecord("path=") },
        { name: "bots", typeflag: "5", mode: 0o755 },
      ]),
    ],
    [
      "PAX empty linkpath= unset fallback",
      makeArchive([
        { name: "PaxHeader/sym", typeflag: "x", data: makePaxRecord("linkpath=") },
        { name: "sym", typeflag: "2", linkname: "../../etc/passwd" },
      ]),
    ],
    [
      "PAX empty size= unset",
      makeArchive([
        { name: "PaxHeader/f", typeflag: "x", data: makePaxRecord("size=") },
        { name: "safe.txt", data: "abc" },
      ]),
    ],
    [
      "global PAX path override",
      makeArchive([
        { name: "PaxHeader", typeflag: "g", data: makePaxRecord("path=/tmp/evil") },
        { name: "safe.txt", data: "evil" },
      ]),
    ],
    [
      "global PAX benign mtime header",
      makeArchive([
        { name: "PaxHeader", typeflag: "g", data: makePaxRecord("mtime=1700000000") },
        { name: "safe.txt", data: "ok" },
      ]),
    ],
    [
      "PAX record with trailing NUL padding inside declared size",
      makeArchive([
        {
          name: "PaxHeader/safe",
          typeflag: "x",
          data: Buffer.concat([makePaxRecord("path=safe.txt"), Buffer.from([0, 0])]),
        },
        { name: "safe.txt", data: "evil" },
      ]),
    ],
    [
      "PAX record length sum mismatch",
      makeArchive([
        { name: "PaxHeader/safe", typeflag: "x", data: "99 path=safe.txt\n" },
        { name: "safe.txt", data: "evil" },
      ]),
    ],
    [
      "PAX record missing equals sign",
      makeArchive([
        { name: "PaxHeader/safe", typeflag: "x", data: "11 pathonly\n" },
        { name: "safe.txt", data: "evil" },
      ]),
    ],
    [
      "PAX duplicate keys in same extended block",
      makeArchive([
        {
          name: "PaxHeader/safe",
          typeflag: "x",
          data: Buffer.concat([makePaxRecord("path=safe.txt"), makePaxRecord("path=other.txt")]),
        },
        { name: "safe.txt", data: "evil" },
      ]),
    ],
    [
      "PAX unknown key rejection",
      makeArchive([
        { name: "PaxHeader/safe", typeflag: "x", data: makePaxRecord("CUSTOM.override=1") },
        { name: "safe.txt", data: "evil" },
      ]),
    ],
    [
      "PAX x combined before GNU L longname",
      makeArchive([
        { name: "PaxHeader/safe", typeflag: "x", data: makePaxRecord("path=safe.txt") },
        { name: "././@LongLink", typeflag: "L", magicBytes: Buffer.from("ustar  \0", "ascii"), data: "../evil.txt\0" },
        { name: "placeholder.txt", data: "evil" },
      ]),
    ],
    [
      "GNU L longname combined before PAX x",
      makeArchive([
        { name: "././@LongLink", typeflag: "L", magicBytes: Buffer.from("ustar  \0", "ascii"), data: "safe.txt\0" },
        { name: "PaxHeader/safe", typeflag: "x", data: makePaxRecord("mtime=1700000000") },
        { name: "placeholder.txt", data: "evil" },
      ]),
    ],
    [
      "dangling mtime-only PAX x at EOF",
      makeArchive([{ name: "PaxHeader/orphan", typeflag: "x", data: makePaxRecord("mtime=1700000000") }]),
    ],
    [
      "empty GNU L longname fallback",
      makeArchive([
        { name: "././@LongLink", typeflag: "L", magicBytes: Buffer.from("ustar  \0", "ascii"), data: "\0" },
        { name: "../escaped-dir", typeflag: "5", mode: 0o755 },
      ]),
    ],
    [
      "non-zero payload size on directory header smuggling",
      makeArchive([{ name: "dir", typeflag: "5", mode: 0o755, data: "x".repeat(512) }]),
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
  const storage = new Storage(root);
  cleanups.push(() => storage.close());
  const server = new WorkspaceTransferServer({ storage });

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
  mkdirSync(join(pushSrc, ".browser-profiles", "p1", "Cache"), { recursive: true });
  writeFileSync(join(pushSrc, ".browser-profiles", "p1", "Cache", "data_0"), "x");
  writeFileSync(join(pushSrc, ".browser-profiles", "p1", "Preferences"), "kept");
  mkdirSync(join(pushSrc, ".pol"), { recursive: true });
  writeFileSync(join(pushSrc, ".pol", "plugins.json"), "{}");
  writeFileSync(join(pushSrc, "debug.log"), "noisy");
  const asset = randomBytes(80_000);
  writeFileSync(join(pushSrc, "asset.bin"), asset, { mode: 0o600 });
  writeFileSync(join(pushSrc, "keep.txt"), "hello from vm");
  symlinkSync("keep.txt", join(pushSrc, "keep-link.txt"));

  const vmPush = server.issueWorkspacePush({ jobId: "vm-push", asker: "did:zu:a", owner: "did:zu:a", gateUrl: liveGateUrl });
  const pushCmd = buildVmTransferCommand(vmPush)
    .replace("POL_XFER_WS=/workspace", `POL_XFER_WS=${pushSrc}`)
    .replace("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${join(root, "tmp")}`);
  expect(Buffer.byteLength(pushCmd)).toBeLessThan(64_000);
  const pushOut = await runShell(pushCmd);
  expect(pushOut.status, pushOut.stderr).toBe(0);

  const pushedArchive = vmPush.takeArchive();
  expect(pushedArchive?.byteLength).toBeGreaterThan(0);
  if (!pushedArchive) throw new Error("expected VM pushed archive");
  expect(pushedArchive.byteLength).toBeLessThan(asset.byteLength);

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
  expect(readFileSync(join(vmDst, "asset.bin")).equals(asset)).toBe(true);
  expect(lstatSync(join(vmDst, "asset.bin")).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(vmDst, "keep.txt"), "utf8")).toBe("hello from vm");
  expect(readlinkSync(join(vmDst, "keep-link.txt"))).toBe("keep.txt");
  expect(lstatSync(join(vmDst, "cached-dir"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(vmDst, "node_modules"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(vmDst, ".browser-profiles", "p1", "Cache"), { throwIfNoEntry: false })).toBeUndefined();
  expect(readFileSync(join(vmDst, ".browser-profiles", "p1", "Preferences"), "utf8")).toBe("kept");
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

  for (const [label, badVmArchive] of [
    [
      "vm-oldgnu",
      makeArchive([
        {
          name: "sym",
          mode: 0o777,
          typeflag: "2",
          linkname: "../../etc/passwd",
          magicBytes: Buffer.from("ustar  \0", "ascii"),
          prefix: "a/b/c",
        },
      ]),
    ],
    [
      "vm-sparse-name",
      makeArchive([
        { name: "PaxHeader/safe.txt", typeflag: "x", data: makePaxRecord("GNU.sparse.name=/tmp/pwned") },
        { name: "safe.txt", data: "evil" },
      ]),
    ],
  ] as const) {
    const pull = server.issueWorkspacePull({
      jobId: label,
      asker: "did:zu:a",
      owner: "did:zu:a",
      archive: badVmArchive,
      gateUrl: liveGateUrl,
    });
    const cmd = buildVmTransferCommand(pull)
      .replace("POL_XFER_WS=/workspace", `POL_XFER_WS=${vmDst}`)
      .replace("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${join(root, "tmp")}`);
    const out = await runShell(cmd);
    expect(out.status, label).not.toBe(0);
    expect(readFileSync(join(vmDst, "keep.txt"), "utf8")).toBe("hello from vm");
  }
});

test("accepts clean POSIX ustar prefix, clean OLDGNU_MAGIC with GNU LongLink, and allowlisted macOS/PAX xattr metadata", async () => {
  const root = tempDir("pol-xfer-compat-");
  const server = new WorkspaceTransferServer();
  const gateUrl = "https://gate.test/.well-known/pol-agent-gate";
  const gateFetch: typeof fetch = (input, init) => server.handle(new Request(String(input), init));

  const binarySchily = Buffer.concat([
    Buffer.from("SCHILY.xattr.com.apple.provenance=", "ascii"),
    Buffer.from([0x01, 0x02, 0x00, 0xfe, 0xff]),
  ]);
  const paxMeta = Buffer.concat([
    makePaxRecord("path=bots/alpha/pax/unicode-文件.txt"),
    makePaxRecord("mtime=1700000000.123456789"),
    makePaxRecord("LIBARCHIVE.xattr.com.example.tag=dGFn"),
    makePaxRecord(binarySchily),
    makePaxRecord("SCHILY.fflags=hidden"),
  ]);

  const compatArchive = makeArchive([
    { name: "note.txt", prefix: "bots/alpha/ustar-prefix/deep", data: "from-ustar-prefix" },
    {
      name: "././@LongLink",
      typeflag: "L",
      magicBytes: Buffer.from("ustar  \0", "ascii"),
      data: "bots/alpha/gnu-long/long-entry.txt\0",
    },
    {
      name: "truncated.txt",
      magicBytes: Buffer.from("ustar  \0", "ascii"),
      data: "from-gnu-longlink",
    },
    { name: "PaxHeader/unicode", typeflag: "x", data: paxMeta },
    { name: "bots/alpha/pax/fallback.txt", data: "from-pax-xattr" },
  ]);

  const scoped = scopeBotWorkspaceArchive(compatArchive, "bots/alpha");
  const dst = join(root, "dst");
  const ticket = server.issueWorkspacePull({
    jobId: "compat-1",
    asker: "did:zu:a",
    owner: "did:zu:a",
    archive: scoped,
    gateUrl,
  });
  await executeWorkspacePull(dst, join(root, "tmp"), ticket, gateFetch);
  expect(readFileSync(join(dst, "ustar-prefix", "deep", "note.txt"), "utf8")).toBe("from-ustar-prefix");
  expect(readFileSync(join(dst, "gnu-long", "long-entry.txt"), "utf8")).toBe("from-gnu-longlink");
  expect(readFileSync(join(dst, "pax", "unicode-文件.txt"), "utf8")).toBe("from-pax-xattr");
});

test("vmExport, executeWorkspacePush, and packTarDirectory enforce identical skip policy for CACHEDIR.TAG and Python tool caches", async () => {
  const root = tempDir("pol-xfer-parity-");
  const src = join(root, "src");
  mkdirSync(join(src, "bots", "alpha", ".pol"), { recursive: true });
  mkdirSync(join(src, "bots", "alpha", ".pytest_cache"), { recursive: true });
  mkdirSync(join(src, "bots", "alpha", ".mypy_cache"), { recursive: true });
  mkdirSync(join(src, "bots", "alpha", ".ruff_cache"), { recursive: true });
  mkdirSync(join(src, "bots", "alpha", "nested-tagged"), { recursive: true });
  mkdirSync(join(src, ".pytest_cache", "v", "cache"), { recursive: true });
  mkdirSync(join(src, ".mypy_cache", "3.12"), { recursive: true });
  mkdirSync(join(src, ".ruff_cache", "0.9.0"), { recursive: true });
  mkdirSync(join(src, "__pycache__"), { recursive: true });
  mkdirSync(join(src, "node_modules", "pkg"), { recursive: true });
  mkdirSync(join(src, ".browser-profiles", "p1", "Cache"), { recursive: true });
  mkdirSync(join(src, "tagged-cache"), { recursive: true });
  mkdirSync(join(src, "not-cache"), { recursive: true });
  mkdirSync(join(src, "oversized-tag"), { recursive: true });
  mkdirSync(join(src, ".pol"), { recursive: true });

  writeFileSync(join(src, "bots", "alpha", "app.py"), "print('ok')\n");
  symlinkSync("app.py", join(src, "bots", "alpha", "current.py"));
  writeFileSync(join(src, "bots", "alpha", ".pol", "plugins.json"), "{}");
  writeFileSync(join(src, "bots", "alpha", ".pytest_cache", "README.md"), "ignored");
  writeFileSync(join(src, "bots", "alpha", ".mypy_cache", "state.json"), "ignored");
  writeFileSync(join(src, "bots", "alpha", ".ruff_cache", "index"), "ignored");
  writeFileSync(join(src, "bots", "alpha", "nested-tagged", "CACHEDIR.TAG"), `${CACHE_DIRECTORY_SIGNATURE}\n# nested\n`);
  writeFileSync(join(src, "bots", "alpha", "nested-tagged", "out.bin"), "ignored");

  writeFileSync(join(src, ".pytest_cache", "v", "cache", "nodeids"), "ignored");
  writeFileSync(join(src, ".mypy_cache", "3.12", "app.meta.json"), "ignored");
  writeFileSync(join(src, ".ruff_cache", "0.9.0", "data.bin"), "ignored");
  writeFileSync(join(src, "__pycache__", "app.cpython-312.pyc"), "ignored");
  writeFileSync(join(src, "node_modules", "pkg", "index.js"), "ignored");
  writeFileSync(join(src, ".browser-profiles", "p1", "Cache", "data_0"), "ignored");
  writeFileSync(join(src, ".browser-profiles", "p1", "SingletonLock"), "ignored");
  writeFileSync(join(src, ".browser-profiles", "p1", "Preferences"), "kept-prefs");
  writeFileSync(join(src, "tagged-cache", "CACHEDIR.TAG"), `${CACHE_DIRECTORY_SIGNATURE}\n`);
  writeFileSync(join(src, "tagged-cache", "artifact.bin"), "ignored");
  writeFileSync(join(src, "not-cache", "CACHEDIR.TAG"), "Signature: wrong\n");
  writeFileSync(join(src, "not-cache", "keep.txt"), "kept-invalid-sig");
  writeFileSync(join(src, "oversized-tag", "CACHEDIR.TAG"), `${CACHE_DIRECTORY_SIGNATURE}\n${"x".repeat(MAX_CACHE_DIRECTORY_TAG_BYTES)}`);
  writeFileSync(join(src, "oversized-tag", "keep.txt"), "kept-oversized-tag");
  writeFileSync(join(src, ".pol", "plugins.json"), "{}");
  writeFileSync(join(src, "run.log"), "ignored");

  const server = new WorkspaceTransferServer();
  const gateUrl = "https://gate.test/.well-known/pol-agent-gate";
  const gateFetch: typeof fetch = (input, init) => server.handle(new Request(String(input), init));

  const pushTicket = server.issueWorkspacePush({ jobId: "push-parity", asker: "did:zu:a", owner: "did:zu:a", gateUrl });
  await executeWorkspacePush(src, pushTicket, gateFetch);
  const pushArchive = pushTicket.takeArchive();
  if (!pushArchive) throw new Error("missing pushed archive");

  const packTarArchive = new Uint8Array(zstdCompressSync(packTarDirectory(src)));

  const vmExportFile = join(root, "vm-export.tar.zst");
  const vmTmp = join(root, "vm-tmp");
  mkdirSync(vmTmp, { recursive: true });
  const vmExportCmd = `${EXPORT_WORKSPACE_SH.replaceAll("/workspace", src).replace("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${vmTmp}`)} > '${vmExportFile}'`;
  const vmExportRes = await runShell(vmExportCmd);
  expect(vmExportRes.status, vmExportRes.stderr).toBe(0);
  const vmExportArchive = new Uint8Array(readFileSync(vmExportFile));

  const snapshotTree = (dir: string, prefix = ""): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      const st = lstatSync(full);
      if (st.isDirectory()) {
        out[`${rel}/`] = "dir";
        Object.assign(out, snapshotTree(full, rel));
      } else if (st.isSymbolicLink()) {
        out[rel] = `link:${readlinkSync(full)}`;
      } else if (st.isFile()) {
        out[rel] = `file:${readFileSync(full, "utf8")}`;
      }
    }
    return out;
  };

  const restoreArchive = async (label: string, archive: Uint8Array) => {
    const dst = join(root, `dst-${label}`);
    const pull = server.issueWorkspacePull({ jobId: `pull-${label}`, asker: "did:zu:a", owner: "did:zu:a", archive, gateUrl });
    await executeWorkspacePull(dst, join(root, "pull-tmp"), pull, gateFetch);
    return snapshotTree(dst);
  };

  const fromPush = await restoreArchive("push", pushArchive);
  const fromVmExport = await restoreArchive("vm-export", vmExportArchive);
  const fromPackTar = await restoreArchive("pack-tar", packTarArchive);

  expect(fromVmExport).toEqual(fromPush);
  expect(fromPackTar).toEqual(fromPush);

  const keys = Object.keys(fromPush);
  expect(keys.some((k) => k.includes(".pytest_cache"))).toBe(false);
  expect(keys.some((k) => k.includes(".mypy_cache"))).toBe(false);
  expect(keys.some((k) => k.includes(".ruff_cache"))).toBe(false);
  expect(keys.some((k) => k.includes("tagged-cache"))).toBe(false);
  expect(keys.some((k) => k.includes("nested-tagged"))).toBe(false);
  expect(fromPush["bots/alpha/app.py"]).toBe("file:print('ok')\n");
  expect(fromPush["bots/alpha/current.py"]).toBe("link:app.py");
  expect(fromPush[".browser-profiles/p1/Preferences"]).toBe("file:kept-prefs");
  expect(fromPush["not-cache/keep.txt"]).toBe("file:kept-invalid-sig");
  expect(fromPush["oversized-tag/keep.txt"]).toBe("file:kept-oversized-tag");
});
