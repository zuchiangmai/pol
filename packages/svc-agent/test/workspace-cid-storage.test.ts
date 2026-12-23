import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync, zstdCompressSync } from "node:zlib";
import { Connection, localDaemon, RemoteError } from "@earendil-works/pi-env";
import { madeBlobs, Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { bodyCid, Cid, encode, RAW, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { EXPORT_WORKSPACE_SH, exeDevSandbox, type SandboxBackend, type SandboxDirectCidTransfer } from "../src/sandbox.ts";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import {
  executeWorkspacePull,
  executeWorkspacePush,
  externalizeArchiveCids,
  extractArchiveCidManifest,
  extractArchiveCidRefs,
  isExcludedWorkspaceArchivePath,
  scopeBotWorkspaceArchive,
  sha256HexOf,
  type WorkspaceCidFileEntry,
  WorkspaceTransferServer,
} from "../src/workspace-transfer.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tarZstOfDir(dir: string): Uint8Array<ArrayBuffer> {
  const tar = execFileSync("tar", ["-cf", "-", "-C", dir, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    maxBuffer: 64 * 1024 * 1024,
  });
  return new Uint8Array(zstdCompressSync(tar));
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

async function seedRecordWithBlob(
  storage: Storage,
  by: string,
  type: string,
  key: string,
  body: ValueMap,
  blobBytes: Uint8Array,
): Promise<Cid> {
  const blobCid = Cid.of(RAW, blobBytes);
  const signer = secretKeySigner(randomSecretKey());
  const fullBody: ValueMap = {
    ...body,
    file: { $type: "blob", ref: blobCid, mime: "application/octet-stream", size: blobBytes.byteLength },
  };
  const encodedBody = encode(fullBody);
  const bCid = bodyCid(fullBody);
  const header = await signRecord({ by, to: CITY, type, key, at: 1_000, prev: [], body: bCid }, signer);
  const rCid = recordCid(header);
  const headerBytes = encode(header);
  storage.write(() => {
    storage.catalog.add(rCid, headerBytes, header, false);
    storage.catalog.putBody(by, bCid, encodedBody);
    const p = join(storage.root, "blobs", Buffer.from(blobCid.digest.subarray(0, 1)).toString("hex"), blobCid.toString());
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, blobBytes);
  }, 1_000);
  return blobCid;
}

function createTier1Sandbox(
  vmRoot: string,
  vmDirs: Map<string, { readonly workspace: string; readonly tmp: string }>,
  opts?: {
    readonly missingDaemon?: boolean;
    readonly onWriteFile?: (path: string, bytes: number) => void;
    readonly onExec?: (argv: readonly string[]) => void;
    readonly onProviderFailure?: (phase: string, category: string) => void;
    readonly forgeExport?: () => Uint8Array | undefined;
    readonly partsOut?: string[];
    readonly httpSshOut?: string[];
    readonly dropOnWrite?: (path: string) => boolean;
  },
) {
  const okReply = (text = "ok\n") => new Response(text, { status: 200, headers: { "x-exe-exit": "0" } });
  const deniedReply = () => new Response("command not allowed by token permissions", { status: 403, headers: { "x-exe-exit": "1" } });
  const ndjsonReply = () =>
    new Response(JSON.stringify({ exit_code: 0 }), {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });

  const vmCreatedAt = new Map<string, string>();

  return exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_cid_tier1_tok",
    image: "exeuntu",
    egress: "none",
    sshIdentityFile: "/tmp/id_ed25519",
    sshKnownHostsFile: "/tmp/known_hosts",
    ...(opts?.onProviderFailure ? { onProviderFailure: (phase, category) => opts.onProviderFailure?.(phase, category) } : {}),
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body === "ls --json") {
        const vms = Array.from(vmDirs.keys(), (vm_name) => ({
          vm_name,
          created_at: vmCreatedAt.get(vm_name) ?? new Date().toISOString(),
          type: "pool",
          pool_name: "default",
          tags: ["pol-sbx"],
          status: "running",
        }));
        return Response.json({ vms });
      }
      if (body.startsWith("new ")) {
        const vmName = /--name\s+([a-z0-9-]+)/i.exec(body)?.[1] ?? `pol-sbx-${vmDirs.size + 1}`;
        const workspace = join(vmRoot, vmName, "workspace");
        const tmp = join(vmRoot, vmName, "tmp");
        mkdirSync(workspace, { recursive: true });
        mkdirSync(tmp, { recursive: true });
        vmDirs.set(vmName, { workspace, tmp });
        vmCreatedAt.set(vmName, new Date().toISOString());
        return okReply("created\n");
      }
      if (body.startsWith("ssh-key ")) return deniedReply();
      if (body.startsWith("ssh ")) {
        opts?.httpSshOut?.push(body);
        if (/\| base64 -d (?:\| dd of=|> )/.test(body)) opts?.partsOut?.push(body);
        const match = /^ssh\s+([a-z0-9-]+)\s+([\s\S]+)$/i.exec(body);
        const vm = match?.[1] ? vmDirs.get(match[1]) : undefined;
        if (vm && match?.[2] && match[2].includes("rm -f") && match[2].includes(".pol-stage-")) {
          const mapped = match[2].replace(
            /(^|[\s'"])\/(workspace|tmp)(?=\/|'|"|\s|$)/g,
            (_, prefix: string, root: string) => `${prefix}${root === "workspace" ? vm.workspace : vm.tmp}`,
          );
          execFileSync("sh", ["-c", `sh -c ${mapped}`]);
        }
        return ndjsonReply();
      }
      return okReply();
    },
    createSshConnection: (connectOpts) => {
      if (opts?.missingDaemon) {
        return new Connection({ command: [join(tmpdir(), "pol-missing-pi-env-daemon")] });
      }
      const vmName = connectOpts.host.split(".")[0] ?? "";
      const inner = new Connection({ command: [localDaemon()] });
      let dead = false;
      return {
        info: inner.info.bind(inner),
        session: inner.session.bind(inner),
        request: async (op: string, json: Record<string, unknown>, reqOpts?: Parameters<Connection["request"]>[2]) => {
          if (dead) {
            throw new RemoteError({ code: "connection_lost", message: "ssh connection lost", lost: true });
          }
          const vm = vmDirs.get(vmName) ?? [...vmDirs.values()].at(-1);
          const remap = (val: unknown) => {
            if (typeof val !== "string" || !vm) return val;
            return val
              .replaceAll("/workspace", vm.workspace)
              .replaceAll("/tmp/pol-ckpt.tar.zst", `${vm.tmp}/pol-ckpt.tar.zst`)
              .replaceAll("/tmp/pol-export-", `${vm.tmp}/pol-export-`)
              .replaceAll("/tmp/pol-known-", `${vm.tmp}/pol-known-`)
              .replaceAll("/tmp/.pol-run-", `${vm.tmp}/.pol-run-`)
              .replaceAll("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${vm.tmp}`);
          };
          const unmapValue = (val: unknown): unknown => {
            if (!vm) return val;
            if (typeof val === "string") return val.replaceAll(vm.workspace, "/workspace");
            if (Array.isArray(val)) return val.map(unmapValue);
            if (val && typeof val === "object") {
              const out: Record<string, unknown> = {};
              for (const [k, v] of Object.entries(val)) out[k] = unmapValue(v);
              return out;
            }
            return val;
          };
          if (op === "write" && typeof json.path === "string") {
            const payload = reqOpts?.payload;
            opts?.onWriteFile?.(json.path, payload instanceof Uint8Array ? payload.byteLength : 0);
            if (opts?.dropOnWrite?.(json.path)) {
              const mapped = remap(json.path);
              if (typeof mapped === "string") {
                mkdirSync(dirname(mapped), { recursive: true });
                writeFileSync(mapped, "partial-stage-bytes");
              }
              dead = true;
              void inner.close();
              throw new RemoteError({ code: "connection_lost", message: "ssh connection lost", lost: true });
            }
          }
          const mappedJson: Record<string, unknown> = { ...json };
          for (const field of ["path", "from", "to", "oldPath", "newPath", "command"]) {
            if (field in mappedJson) mappedJson[field] = remap(mappedJson[field]);
          }
          if (Array.isArray(mappedJson.argv)) {
            opts?.onExec?.(mappedJson.argv.map(String));
            mappedJson.argv = mappedJson.argv.map(remap);
          }
          if ("cwd" in mappedJson && mappedJson.cwd !== "/") mappedJson.cwd = remap(mappedJson.cwd);
          const reply = await inner.request(op, mappedJson, reqOpts);
          if (op === "exec" && vm && opts?.forgeExport && Array.isArray(json.argv)) {
            const cmd = json.argv.map(String).join(" ");
            const match = /> '(\/tmp\/pol-export-[^']+\.tar\.zst)'/.exec(cmd);
            const forged = match?.[1] ? opts.forgeExport() : undefined;
            if (match?.[1] && forged) {
              writeFileSync(join(vm.tmp, match[1].slice("/tmp/".length)), forged);
            }
          }
          return { ...reply, json: unmapValue(reply.json) as Record<string, unknown> };
        },
        kill: inner.kill.bind(inner),
        close: inner.close.bind(inner),
      } as unknown as Connection;
    },
  });
}

test("externalizeArchiveCids externalizes >=64KB files including hardlinks, preserves metadata, and leaves small archives untouched", async () => {
  const root = tempDir("pol-ext-cids-");
  const smallSrc = join(root, "small-src");
  mkdirSync(join(smallSrc, "notes"), { recursive: true });
  writeFileSync(join(smallSrc, "notes", "a.txt"), "tiny content", { mode: 0o640 });
  symlinkSync("a.txt", join(smallSrc, "notes", "a-link.txt"));
  const smallArchive = tarZstOfDir(smallSrc);

  const smallPut = vi.fn((bytes: Uint8Array) => ({ cid: Cid.of(RAW, bytes).toString(), size: bytes.byteLength }));
  const unchanged = externalizeArchiveCids(smallArchive, smallPut);
  expect(unchanged).toBe(smallArchive);
  expect(smallPut).not.toHaveBeenCalled();

  const mixedSrc = join(root, "mixed-src");
  mkdirSync(join(mixedSrc, "work", "slides"), { recursive: true });
  mkdirSync(join(mixedSrc, ".pol"), { recursive: true });
  const slideBytes = new Uint8Array(randomBytes(92_000));
  const scriptBytes = new Uint8Array(randomBytes(70_000));
  const internalBytes = new Uint8Array(randomBytes(80_000));
  writeFileSync(join(mixedSrc, "work", "slides", "slide-001.png"), slideBytes, { mode: 0o600 });
  linkSync(join(mixedSrc, "work", "slides", "slide-001.png"), join(mixedSrc, "work", "slides", "slide-copy.png"));
  writeFileSync(join(mixedSrc, "work", "run.sh"), scriptBytes, { mode: 0o755 });
  writeFileSync(join(mixedSrc, "work", "note.md"), "small note");
  symlinkSync("note.md", join(mixedSrc, "work", "latest.md"));
  writeFileSync(join(mixedSrc, ".pol", "internal.bin"), internalBytes, { mode: 0o600 });

  const monolithic = tarZstOfDir(mixedSrc);
  expect(monolithic.byteLength).toBeGreaterThan(200_000);

  const storage = new Storage(root);
  cleanups.push(() => storage.close());
  const blobs = madeBlobs(storage, "agent");
  const putBlob = vi.fn((bytes: Uint8Array) => {
    const cid = blobs.put(bytes, 1_000);
    return { cid: cid.toString(), size: bytes.byteLength };
  });

  const light = externalizeArchiveCids(monolithic, putBlob);
  expect(light.byteLength).toBeLessThan(120_000);
  expect(putBlob).toHaveBeenCalledTimes(2);

  const manifest = extractArchiveCidManifest(light);
  expect(manifest.map((entry) => entry.path)).toEqual(["work/run.sh", "work/slides/slide-001.png", "work/slides/slide-copy.png"]);
  expect(manifest[1]?.cid).toBe(manifest[2]?.cid);
  expect(manifest[1]?.cid).toBe(Cid.of(RAW, slideBytes).toString());
  expect(manifest[0]?.mode).toBe(0o755);
  expect(manifest[1]?.mode).toBe(0o600);

  const server = new WorkspaceTransferServer({ storage });
  const gateUrl = "https://gate.test/.well-known/pol-agent-gate";
  const pull = server.issueWorkspacePull({ jobId: "ext-roundtrip", asker: ALICE, owner: ALICE, archive: light, gateUrl });
  const dst = join(root, "dst");
  await executeWorkspacePull(dst, join(root, "tmp"), pull, (input, init) => server.handle(new Request(String(input), init)));

  expect(Buffer.compare(readFileSync(join(dst, "work", "slides", "slide-001.png")), slideBytes)).toBe(0);
  expect(Buffer.compare(readFileSync(join(dst, "work", "slides", "slide-copy.png")), slideBytes)).toBe(0);
  expect(Buffer.compare(readFileSync(join(dst, "work", "run.sh")), scriptBytes)).toBe(0);
  expect(lstatSync(join(dst, "work", "run.sh")).mode & 0o777).toBe(0o755);
  expect(lstatSync(join(dst, "work", "slides", "slide-001.png")).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(dst, "work", "note.md"), "utf8")).toBe("small note");
  expect(readlinkSync(join(dst, "work", "latest.md"))).toBe("note.md");
  expect(Buffer.compare(readFileSync(join(dst, ".pol", "internal.bin")), internalBytes)).toBe(0);
  expect(existsSync(join(dst, ".pol", "cid-files.json"))).toBe(false);
});

test("Tier 1 SSH importWorkspace hydrates CID blobs incrementally, skips matching VM blobs, and falls back to materializeForDisk on connection loss", async () => {
  const root = tempDir("pol-tier1-cid-import-");
  const storage = new Storage(root);
  cleanups.push(() => storage.close());
  const blobs = madeBlobs(storage, "agent");

  const src = join(root, "src");
  mkdirSync(join(src, "work"), { recursive: true });
  const blobA = new Uint8Array(randomBytes(85_000));
  const blobB = new Uint8Array(randomBytes(95_000));
  writeFileSync(join(src, "work", "a.bin"), blobA, { mode: 0o600 });
  writeFileSync(join(src, "work", "b.bin"), blobB, { mode: 0o640 });
  writeFileSync(join(src, "work", "readme.txt"), "light tar text");

  const blobMap = new Map<string, Uint8Array>();
  const light = externalizeArchiveCids(tarZstOfDir(src), (bytes) => {
    const cid = blobs.put(bytes, 1_000).toString();
    blobMap.set(cid, bytes);
    return { cid, size: bytes.byteLength };
  });
  expect(light.byteLength).toBeLessThan(16_384);

  const vmRoot = join(root, "vms");
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const writtenPaths: string[] = [];
  const sandbox = createTier1Sandbox(vmRoot, vmDirs, {
    onWriteFile: (path) => writtenPaths.push(path),
  });
  cleanups.push(() => sandbox.dispose?.());

  expect(sandbox.supportsDirectCidTransfer?.()).toBe(true);

  const readBlob = vi.fn((entry: WorkspaceCidFileEntry) => blobMap.get(entry.cid));
  const materializeForDisk = vi.fn(async () => tarZstOfDir(src));
  const cidTransfer: SandboxDirectCidTransfer = { readBlob, materializeForDisk };

  await sandbox.importWorkspace?.("t1-cid-1", light, 15_000, undefined, false, undefined, undefined, false, 15_000, cidTransfer);

  expect(materializeForDisk).not.toHaveBeenCalled();
  expect(readBlob).toHaveBeenCalledTimes(2);
  const vm1 = [...vmDirs.values()][0];
  if (!vm1) throw new Error("expected first VM");
  expect(readFileSync(join(vm1.workspace, "work", "readme.txt"), "utf8")).toBe("light tar text");
  expect(Buffer.compare(readFileSync(join(vm1.workspace, "work", "a.bin")), blobA)).toBe(0);
  expect(Buffer.compare(readFileSync(join(vm1.workspace, "work", "b.bin")), blobB)).toBe(0);
  expect(lstatSync(join(vm1.workspace, "work", "a.bin")).mode & 0o777).toBe(0o600);
  expect(lstatSync(join(vm1.workspace, "work", "b.bin")).mode & 0o777).toBe(0o640);
  expect(existsSync(join(vm1.workspace, ".pol", "cid-files.json"))).toBe(false);

  rmSync(join(vm1.workspace, "work", "b.bin"));
  writeFileSync(join(vm1.workspace, "work", "stale.txt"), "remove me");
  readBlob.mockClear();
  writtenPaths.length = 0;

  await sandbox.importWorkspace?.("t1-cid-1", light, 15_000, undefined, false, undefined, undefined, false, 15_000, cidTransfer);

  expect(materializeForDisk).not.toHaveBeenCalled();
  expect(readBlob).toHaveBeenCalledTimes(1);
  expect(readBlob.mock.calls[0]?.[0]?.path).toBe("work/b.bin");
  expect(writtenPaths.filter((p) => p.includes(".pol-stage-"))).toHaveLength(1);
  expect(Buffer.compare(readFileSync(join(vm1.workspace, "work", "a.bin")), blobA)).toBe(0);
  expect(Buffer.compare(readFileSync(join(vm1.workspace, "work", "b.bin")), blobB)).toBe(0);
  expect(existsSync(join(vm1.workspace, "work", "stale.txt"))).toBe(false);

  mkdirSync(join(vm1.workspace, "bots", "editor", "work"), { recursive: true });
  writeFileSync(join(vm1.workspace, "bots", "editor", "work", "a.bin"), blobA, { mode: 0o600 });
  readBlob.mockClear();
  writtenPaths.length = 0;
  await sandbox.importWorkspace?.("t1-cid-1", light, 15_000, undefined, false, undefined, "bots/editor", true, 15_000, cidTransfer);
  expect(materializeForDisk).not.toHaveBeenCalled();
  expect(readBlob).toHaveBeenCalledTimes(1);
  expect(readBlob.mock.calls[0]?.[0]?.path).toBe("work/b.bin");
  expect(Buffer.compare(readFileSync(join(vm1.workspace, "bots", "editor", "work", "a.bin")), blobA)).toBe(0);
  expect(Buffer.compare(readFileSync(join(vm1.workspace, "bots", "editor", "work", "b.bin")), blobB)).toBe(0);

  const fallbackParts: string[] = [];
  const brokenVmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const brokenSandbox = createTier1Sandbox(join(root, "vms-broken"), brokenVmDirs, {
    missingDaemon: true,
    partsOut: fallbackParts,
  });
  cleanups.push(() => brokenSandbox.dispose?.());

  const diskArchive = tarZstOfDir(src);
  const fallbackMaterialize = vi.fn(async () => diskArchive);
  await brokenSandbox.importWorkspace?.("t1-cid-fallback", light, 15_000, undefined, false, undefined, undefined, false, 15_000, {
    readBlob,
    materializeForDisk: fallbackMaterialize,
  });
  expect(fallbackMaterialize).toHaveBeenCalledTimes(1);
  expect(fallbackParts.length).toBeGreaterThan(0);
}, 30_000);

test("Tier 1 SSH exportWorkspace skips unchanged knownCids, includes newly changed large files, and rejects forged VM CIDs", async () => {
  const root = tempDir("pol-tier1-cid-export-");
  const vmRoot = join(root, "vms");
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();

  let forgedArchive: Uint8Array | undefined;
  const sandbox = createTier1Sandbox(vmRoot, vmDirs, {
    forgeExport: () => forgedArchive,
  });
  cleanups.push(() => sandbox.dispose?.());

  const unchangedBlob = new Uint8Array(randomBytes(120_000));
  const changedBlob = new Uint8Array(randomBytes(90_000));
  const unchangedCid = Cid.of(RAW, unchangedBlob).toString();
  const knownCids: WorkspaceCidFileEntry[] = [
    {
      path: "work/deck.pdf",
      cid: unchangedCid,
      sha256: sha256HexOf(unchangedBlob),
      size: unchangedBlob.byteLength,
      mode: 0o600,
    },
  ];

  await sandbox.ensureSession?.("t1-exp", 10_000);
  const vm = [...vmDirs.values()][0];
  if (!vm) throw new Error("expected VM");
  mkdirSync(join(vm.workspace, "work"), { recursive: true });
  writeFileSync(join(vm.workspace, "work", "deck.pdf"), unchangedBlob, { mode: 0o600 });
  writeFileSync(join(vm.workspace, "work", "notes.md"), "updated notes");

  const exportedUnchanged = await sandbox.exportWorkspace?.("t1-exp", 15_000, undefined, false, undefined, knownCids);
  if (!exportedUnchanged) throw new Error("expected exported archive");
  expect(exportedUnchanged.byteLength).toBeLessThan(16_384);
  expect(extractArchiveCidManifest(exportedUnchanged)).toEqual([
    {
      path: "work/deck.pdf",
      cid: unchangedCid,
      sha256: sha256HexOf(unchangedBlob),
      size: unchangedBlob.byteLength,
      mode: 0o600,
    },
  ]);

  writeFileSync(join(vm.workspace, "work", "new-slide.png"), changedBlob, { mode: 0o644 });
  const exportedWithNew = await sandbox.exportWorkspace?.("t1-exp", 15_000, undefined, false, undefined, knownCids);
  if (!exportedWithNew) throw new Error("expected exported archive with new file");
  expect(exportedWithNew.byteLength).toBeGreaterThan(80_000);
  expect(exportedWithNew.byteLength).toBeLessThan(160_000);
  expect(extractArchiveCidManifest(exportedWithNew).map((e) => e.path)).toEqual(["work/deck.pdf"]);

  const forgeDir = join(root, "forged");
  mkdirSync(join(forgeDir, ".pol"), { recursive: true });
  const stolenBytes = new Uint8Array(randomBytes(70_000));
  writeFileSync(
    join(forgeDir, ".pol", "cid-files.json"),
    JSON.stringify({
      v: 1,
      files: [
        {
          path: "work/stolen.bin",
          cid: Cid.of(RAW, stolenBytes).toString(),
          sha256: sha256HexOf(stolenBytes),
          size: stolenBytes.byteLength,
          mode: 0o600,
        },
      ],
    }),
  );
  forgedArchive = tarZstOfDir(forgeDir);
  await expect(sandbox.exportWorkspace?.("t1-exp", 15_000, undefined, false, undefined, knownCids)).rejects.toThrow(/unauthorized CID/i);
  await expect(sandbox.exportWorkspace?.("t1-exp", 15_000, undefined, false, undefined)).rejects.toThrow(/unauthorized CID/i);
}, 30_000);

test("AgentRunner externalizes direct egress=none checkpoints, skips forDisk over SSH, avoids false dirtying on clean restore and read-only prepareComputer, and uses verified() in preflight", async () => {
  const root = tempDir("pol-runner-cid-e2e-");
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  cleanups.push(async () => {
    await store.close();
    storage.close();
  });

  const blobs = madeBlobs(storage, "agent");
  const keepBlob = (bytes: Uint8Array) => {
    const cid = blobs.put(bytes, 1_000);
    return { cid: cid.toString(), size: bytes.byteLength };
  };

  const vmRoot = join(root, "vms");
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const rawSandbox = createTier1Sandbox(vmRoot, vmDirs);
  const exportCalls: Array<{ readonly sessionId: string; readonly knownCount: number }> = [];
  const sandbox: SandboxBackend = {
    ...rawSandbox,
    async exportWorkspace(sessionId, timeoutMs, signal, allowNet, transfer, knownCids) {
      exportCalls.push({ sessionId, knownCount: knownCids?.length ?? 0 });
      return rawSandbox.exportWorkspace!(sessionId, timeoutMs, signal, allowNet, transfer, knownCids);
    },
  };
  cleanups.push(() => sandbox.dispose?.());

  const checkpoints = new LocalDiskCheckpointStore(root);
  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const largeMedia = new Uint8Array(randomBytes(110_000));
  const largeMediaCid = Cid.of(RAW, largeMedia).toString();
  const largeMedia2 = new Uint8Array(randomBytes(95_000));

  let mode: "seed" | "chat_only" | "readonly_prepare" | "mutate_more" | "readonly_new_job" = "seed";
  const prepareToolCalls: boolean[] = [];
  const readOnlyProbeTool = {
    name: "read_only_probe",
    description: "Inspect workspace read-only",
    parameters: { type: "object", properties: {} },
    async execute(_input: Record<string, unknown>, ctx: Parameters<NonNullable<ReturnType<ToolRegistry["get"]>>["execute"]>[1]) {
      await ctx.prepareComputer?.({ readOnly: true });
      prepareToolCalls.push(true);
      return { ok: true };
    },
  };

  const { runner, gate } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    checkpoints,
    keepBlob,
    closeSandboxOnDone: true,
    tools: new ToolRegistry([
      ...createBuiltinTools({ store, storage, keepBlob, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
      readOnlyProbeTool,
    ]),
    getSandbox: () => sandbox,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "mock-model",
      async chat(req) {
        const last = req.messages.at(-1);
        if (mode === "chat_only") {
          return { model: "mock-model", tokens: 5, cut: false, text: "Pure chat reply" };
        }
        if (last?.role === "tool") {
          const activeWs = [...vmDirs.values()].at(-1)?.workspace;
          if (mode === "seed" && activeWs) {
            mkdirSync(join(activeWs, "bots", "editor", "work"), { recursive: true });
            writeFileSync(join(activeWs, "bots", "editor", "work", "slide-001.png"), largeMedia, { mode: 0o600 });
          } else if (mode === "mutate_more" && activeWs) {
            writeFileSync(join(activeWs, "bots", "editor", "work", "slide-002.png"), largeMedia2, { mode: 0o600 });
          }
          return { model: "mock-model", tokens: 10, cut: false, text: "Done" };
        }
        if (mode === "seed" || mode === "mutate_more") {
          return {
            model: "mock-model",
            tokens: 10,
            cut: false,
            text: "",
            calls: [
              {
                id: `w_${mode}`,
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "marker.txt", content: mode }) },
              },
            ],
          };
        }
        return {
          model: "mock-model",
          tokens: 10,
          cut: false,
          text: "",
          calls: [{ id: `ro_${mode}`, type: "function", function: { name: "pol_read_only_probe", arguments: "{}" } }],
        };
      },
    },
    is: () => true,
  });
  cleanups.push(() => runner.dispose());

  const { job } = runner.start(ALICE, { bot: "editor", ask: "Create slide" });
  await runner.drain();
  expect(store.getJob(job)?.state).toBe("done");
  expect(exportCalls).toHaveLength(1);

  const teamKey = teamComputerKey(CITY, ALICE);
  const teamHome = store.getComputer(teamKey);
  expect(teamHome?.homeSeq).toBe(1);
  const ckpt1 = checkpoints.load(CITY, ALICE, teamKey, 1);
  if (!ckpt1) throw new Error("expected team checkpoint 1");
  expect(ckpt1.byteLength).toBeLessThan(65_536);
  expect(extractArchiveCidRefs(ckpt1).has(largeMediaCid)).toBe(true);
  expect(checkpoints.retainedBlobs().has(largeMediaCid)).toBe(true);

  const origIssuePull = gate.issueWorkspacePull.bind(gate);
  const forDiskSpies: Array<ReturnType<typeof vi.fn>> = [];
  vi.spyOn(gate, "issueWorkspacePull").mockImplementation((opts) => {
    const ticket = origIssuePull(opts);
    const spy = vi.fn(ticket.forDisk);
    forDiskSpies.push(spy);
    return { ...ticket, forDisk: spy };
  });

  const loadSpy = vi.spyOn(checkpoints, "load");
  const verifiedSpy = vi.spyOn(checkpoints, "verified");

  mode = "chat_only";
  runner.say(ALICE, job, "Quick question without VM");
  await runner.drain();
  expect(store.getJob(job)?.state).toBe("done");
  expect(verifiedSpy).toHaveBeenCalledWith(CITY, ALICE, teamKey, 1);
  expect(loadSpy.mock.calls.filter((c) => c[2] === teamKey)).toHaveLength(0);
  expect(exportCalls).toHaveLength(1);

  loadSpy.mockClear();
  verifiedSpy.mockClear();
  mode = "readonly_prepare";
  runner.say(ALICE, job, "Inspect workspace read-only after cold restore");
  await runner.drain();
  expect(store.getJob(job)?.state).toBe("done");
  expect(prepareToolCalls).toHaveLength(1);
  expect(verifiedSpy).toHaveBeenCalledWith(CITY, ALICE, teamKey, 1);
  expect(loadSpy.mock.calls.filter((c) => c[2] === teamKey)).toHaveLength(1);
  expect(forDiskSpies.length).toBeGreaterThan(0);
  for (const spy of forDiskSpies) expect(spy).not.toHaveBeenCalled();
  expect(exportCalls).toHaveLength(1);
  expect(store.getCheckpointState(job, 3)).toMatchObject({ workspaceArchive: false, workspaceSeq: 1 });

  const restoredWs = [...vmDirs.values()].at(-1)?.workspace;
  if (!restoredWs) throw new Error("expected restored VM workspace");
  expect(Buffer.compare(readFileSync(join(restoredWs, "bots", "editor", "work", "slide-001.png")), largeMedia)).toBe(0);

  mode = "readonly_new_job";
  const newJob = runner.start(ALICE, { bot: "editor", continueBot: false, ask: "Read-only new team job" });
  await runner.drain();
  expect(store.getJob(newJob.job)?.state).toBe("done");
  expect(exportCalls).toHaveLength(1);

  mode = "mutate_more";
  runner.say(ALICE, job, "Add a second slide");
  await runner.drain();
  expect(store.getJob(job)?.state).toBe("done");
  expect(exportCalls).toHaveLength(2);
  expect(exportCalls[1]?.knownCount).toBe(1);
  const ckpt2 = checkpoints.load(CITY, ALICE, teamKey, 2);
  if (!ckpt2) throw new Error("expected team checkpoint 2");
  expect(ckpt2.byteLength).toBeLessThan(65_536);
  expect(extractArchiveCidRefs(ckpt2).has(largeMediaCid)).toBe(true);
  expect(extractArchiveCidRefs(ckpt2).has(Cid.of(RAW, largeMedia2).toString())).toBe(true);
}, 45_000);

test("nested .pol/cid-files.json is stripped on export and scopeBotWorkspaceArchive, bots/<id>/.pi|.pol stay inline, and clean() keeps 0444 files read-only", async () => {
  expect(isExcludedWorkspaceArchivePath(".pol/cid-files.json", false)).toBe(true);
  expect(isExcludedWorkspaceArchivePath("bots/alpha/.pol/cid-files.json", false)).toBe(true);
  expect(isExcludedWorkspaceArchivePath("bots/alpha/sub/.pol/cid-files.json", false)).toBe(true);

  const root = tempDir("pol-nested-cid-sec-");
  const storage = new Storage(root);
  cleanups.push(() => storage.close());
  const blobs = madeBlobs(storage, "agent");
  const victimBytes = new Uint8Array(randomBytes(75_000));
  const victimCid = blobs.put(victimBytes, 1_000).toString();
  const piLarge = new Uint8Array(randomBytes(72_000));
  const polLarge = new Uint8Array(randomBytes(74_000));
  const workLarge = new Uint8Array(randomBytes(76_000));
  const workCid = blobs.put(workLarge, 1_000).toString();

  const ws = join(root, "ws");
  mkdirSync(join(ws, "bots", "alpha", ".pol"), { recursive: true });
  mkdirSync(join(ws, "bots", "alpha", ".pi"), { recursive: true });
  mkdirSync(join(ws, "bots", "alpha", "work"), { recursive: true });
  mkdirSync(join(ws, "bots", "alpha", "nested", ".pol"), { recursive: true });
  const forgedManifest = JSON.stringify({
    v: 1,
    files: [
      {
        path: "stolen.bin",
        cid: victimCid,
        sha256: sha256HexOf(victimBytes),
        size: victimBytes.byteLength,
        mode: 0o600,
      },
    ],
  });
  writeFileSync(join(ws, "bots", "alpha", ".pol", "cid-files.json"), forgedManifest);
  writeFileSync(join(ws, "bots", "alpha", "nested", ".pol", "cid-files.json"), forgedManifest);
  writeFileSync(join(ws, "bots", "alpha", ".pi", "large.bin"), piLarge, { mode: 0o600 });
  writeFileSync(join(ws, "bots", "alpha", ".pol", "large.bin"), polLarge, { mode: 0o600 });
  writeFileSync(join(ws, "bots", "alpha", "work", "public.bin"), workLarge, { mode: 0o600 });
  const roPath = join(ws, "bots", "alpha", "readonly.txt");
  writeFileSync(roPath, "do not chmod me", { mode: 0o444 });
  chmodSync(roPath, 0o444);

  const vmTmp = join(root, "vm-tmp");
  mkdirSync(vmTmp, { recursive: true });
  const knownFile = join(root, "known.json");
  writeFileSync(
    knownFile,
    JSON.stringify([
      { path: "bots/alpha/.pi/large.bin", cid: Cid.of(RAW, piLarge).toString(), sha256: sha256HexOf(piLarge), size: piLarge.byteLength },
      {
        path: "bots/alpha/.pol/large.bin",
        cid: Cid.of(RAW, polLarge).toString(),
        sha256: sha256HexOf(polLarge),
        size: polLarge.byteLength,
      },
      { path: "bots/alpha/work/public.bin", cid: workCid, sha256: sha256HexOf(workLarge), size: workLarge.byteLength },
    ]),
  );
  const vmExportFile = join(root, "vm-export.tar.zst");
  const vmExportCmd = `export POL_EXPORT_KNOWN_CIDS='${knownFile}' && ${EXPORT_WORKSPACE_SH.replaceAll("/workspace", ws).replace("POL_XFER_TMP=/tmp", `POL_XFER_TMP=${vmTmp}`)} > '${vmExportFile}'`;
  const vmExportRes = await runShell(vmExportCmd);
  expect(vmExportRes.status, vmExportRes.stderr).toBe(0);
  expect(lstatSync(roPath).mode & 0o777).toBe(0o444);

  const exportedArchive = new Uint8Array(readFileSync(vmExportFile));
  expect(extractArchiveCidManifest(exportedArchive).map((e) => e.path)).toEqual(["bots/alpha/work/public.bin"]);

  const scopedExported = scopeBotWorkspaceArchive(exportedArchive, "bots/alpha");
  expect(extractArchiveCidManifest(scopedExported).map((e) => e.path)).toEqual(["work/public.bin"]);

  const server = new WorkspaceTransferServer({ storage });
  const gateUrl = "https://gate.test/.well-known/pol-agent-gate";
  const gateFetch: typeof fetch = (input, init) => server.handle(new Request(String(input), init));
  const dst1 = join(root, "dst-exported");
  await executeWorkspacePull(
    dst1,
    join(root, "pull-tmp-1"),
    server.issueWorkspacePull({ jobId: "scoped-exported", asker: ALICE, owner: ALICE, archive: scopedExported, gateUrl }),
    gateFetch,
  );
  expect(Buffer.compare(readFileSync(join(dst1, ".pi", "large.bin")), piLarge)).toBe(0);
  expect(Buffer.compare(readFileSync(join(dst1, ".pol", "large.bin")), polLarge)).toBe(0);
  expect(Buffer.compare(readFileSync(join(dst1, "work", "public.bin")), workLarge)).toBe(0);
  expect(existsSync(join(dst1, "stolen.bin"))).toBe(false);
  expect(existsSync(join(dst1, ".pol", "cid-files.json"))).toBe(false);
  expect(existsSync(join(dst1, "nested", ".pol", "cid-files.json"))).toBe(false);

  const rawCraftedTar = tarZstOfDir(ws);
  const putSeen: number[] = [];
  const externalizedRaw = externalizeArchiveCids(rawCraftedTar, (bytes) => {
    putSeen.push(bytes.byteLength);
    return { cid: blobs.put(bytes, 1_000).toString(), size: bytes.byteLength };
  });
  expect(putSeen).toEqual([workLarge.byteLength]);
  expect(extractArchiveCidManifest(externalizedRaw).map((e) => e.path)).toEqual(["bots/alpha/work/public.bin"]);

  const scopedCrafted = scopeBotWorkspaceArchive(rawCraftedTar, "bots/alpha");
  expect(extractArchiveCidManifest(scopedCrafted)).toEqual([]);
  const dst2 = join(root, "dst-crafted");
  await executeWorkspacePull(
    dst2,
    join(root, "pull-tmp-2"),
    server.issueWorkspacePull({ jobId: "scoped-crafted", asker: ALICE, owner: ALICE, archive: scopedCrafted, gateUrl }),
    gateFetch,
  );
  expect(existsSync(join(dst2, "stolen.bin"))).toBe(false);
  expect(existsSync(join(dst2, ".pol", "cid-files.json"))).toBe(false);
  expect(existsSync(join(dst2, "nested", ".pol", "cid-files.json"))).toBe(false);
  expect(Buffer.compare(readFileSync(join(dst2, ".pi", "large.bin")), piLarge)).toBe(0);
  expect(Buffer.compare(readFileSync(join(dst2, ".pol", "large.bin")), polLarge)).toBe(0);

  const pushTicket = server.issueWorkspacePush({ jobId: "push-nested", asker: ALICE, owner: ALICE, gateUrl });
  await executeWorkspacePush(ws, pushTicket, gateFetch);
  const pushed = pushTicket.takeArchive();
  if (!pushed) throw new Error("expected pushed archive");
  expect(extractArchiveCidManifest(pushed).map((e) => e.path)).toEqual(["bots/alpha/work/public.bin"]);
  const scopedPushed = scopeBotWorkspaceArchive(pushed, "bots/alpha");
  expect(extractArchiveCidManifest(scopedPushed).map((e) => e.path)).toEqual(["work/public.bin"]);
}, 30_000);

test("mid-transfer SSH connectionLost during CID blob writeFile cleans up .pol-stage-* via HTTP and falls back cleanly to Tier 3", async () => {
  const root = tempDir("pol-mid-drop-");
  const src = join(root, "src");
  mkdirSync(join(src, "work"), { recursive: true });
  const blobA = new Uint8Array(randomBytes(82_000));
  const blobB = new Uint8Array(randomBytes(84_000));
  writeFileSync(join(src, "work", "a.bin"), blobA, { mode: 0o600 });
  writeFileSync(join(src, "work", "b.bin"), blobB, { mode: 0o600 });
  writeFileSync(join(src, "work", "note.txt"), "hello");
  const blobMap = new Map<string, Uint8Array>();
  const light = externalizeArchiveCids(tarZstOfDir(src), (bytes) => {
    const cid = Cid.of(RAW, bytes).toString();
    blobMap.set(cid, bytes);
    return { cid, size: bytes.byteLength };
  });
  const fullDisk = tarZstOfDir(src);

  const vmRoot = join(root, "vms");
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const httpSshOut: string[] = [];
  const partsOut: string[] = [];
  const failures: string[] = [];
  const sshExecAfterDrop: string[] = [];
  let dropped = false;

  const sandbox = createTier1Sandbox(vmRoot, vmDirs, {
    httpSshOut,
    partsOut,
    onProviderFailure: (phase, category) => failures.push(`${phase}:${category}`),
    onExec: (argv) => {
      if (dropped) sshExecAfterDrop.push(argv.join(" "));
    },
    dropOnWrite: (path) => {
      if (!dropped && path.includes(".pol-stage-")) {
        dropped = true;
        return true;
      }
      return false;
    },
  });
  cleanups.push(() => sandbox.dispose?.());

  const materializeForDisk = vi.fn(async () => fullDisk);
  await sandbox.importWorkspace?.("t1-mid-drop", light, 15_000, undefined, false, undefined, undefined, false, 15_000, {
    verifyBlob: (entry) => blobMap.has(entry.cid),
    readBlob: (entry) => blobMap.get(entry.cid),
    materializeForDisk,
  });

  expect(dropped).toBe(true);
  expect(failures).toContain("ssh:transport");
  expect(materializeForDisk).toHaveBeenCalledTimes(1);
  expect(partsOut.length).toBeGreaterThan(0);
  expect(httpSshOut.some((cmd) => cmd.includes("rm -f") && cmd.includes(".pol-stage-"))).toBe(true);
  expect(sshExecAfterDrop.some((cmd) => cmd.includes("rm -f") && cmd.includes(".pol-stage-"))).toBe(false);
  const vm = [...vmDirs.values()][0];
  if (!vm) throw new Error("expected VM");
  expect(readdirSync(join(vm.workspace, "work")).filter((name) => name.startsWith(".pol-stage-"))).toEqual([]);
}, 30_000);

test("missing or denied CID blobs fail upfront before wiping /workspace", async () => {
  const root = tempDir("pol-preverify-");
  const src = join(root, "src");
  mkdirSync(join(src, "work"), { recursive: true });
  const blobA = new Uint8Array(randomBytes(80_000));
  writeFileSync(join(src, "work", "a.bin"), blobA, { mode: 0o600 });
  const light = externalizeArchiveCids(tarZstOfDir(src), (bytes) => ({
    cid: Cid.of(RAW, bytes).toString(),
    size: bytes.byteLength,
  }));

  const vmRoot = join(root, "vms");
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const sandbox = createTier1Sandbox(vmRoot, vmDirs);
  cleanups.push(() => sandbox.dispose?.());

  await sandbox.ensureSession?.("t1-preverify", 10_000);
  const vm = [...vmDirs.values()][0];
  if (!vm) throw new Error("expected VM");
  writeFileSync(join(vm.workspace, "keep.txt"), "must survive");

  await expect(
    sandbox.importWorkspace?.("t1-preverify", light, 15_000, undefined, false, undefined, undefined, false, 15_000, {
      verifyBlob: () => false,
      readBlob: () => undefined,
      materializeForDisk: async () => tarZstOfDir(src),
    }),
  ).rejects.toThrow(/workspace blob not found/i);
  expect(readFileSync(join(vm.workspace, "keep.txt"), "utf8")).toBe("must survive");

  await expect(
    sandbox.importWorkspace?.("t1-preverify", light, 15_000, undefined, false, undefined, undefined, false, 15_000, {
      verifyBlob: () => {
        throw new Error("blob belongs to another user's private record");
      },
      readBlob: () => blobA,
      materializeForDisk: async () => tarZstOfDir(src),
    }),
  ).rejects.toThrow(/private record/i);
  expect(readFileSync(join(vm.workspace, "keep.txt"), "utf8")).toBe("must survive");

  const runnerRoot = tempDir("pol-preverify-runner-");
  const storage = new Storage(runnerRoot);
  const store = await AgentStore.open(agentDbPath(runnerRoot));
  cleanups.push(async () => {
    await store.close();
    storage.close();
  });
  const bobSecret = new Uint8Array(randomBytes(82_000));
  const bobCid = (await seedRecordWithBlob(storage, BOB, "me/note", "bob-priv", { title: "Private" }, bobSecret)).toString();
  const deniedManifestDir = join(runnerRoot, "denied-manifest");
  mkdirSync(join(deniedManifestDir, ".pol"), { recursive: true });
  writeFileSync(
    join(deniedManifestDir, ".pol", "cid-files.json"),
    JSON.stringify({
      v: 1,
      files: [{ path: "bots/editor/secret.bin", cid: bobCid, sha256: sha256HexOf(bobSecret), size: bobSecret.byteLength, mode: 0o600 }],
    }),
    { mode: 0o600 },
  );
  const deniedArchive = tarZstOfDir(deniedManifestDir);
  const teamKey = teamComputerKey(CITY, ALICE);
  const checkpoints = new LocalDiskCheckpointStore(runnerRoot);
  const saved = checkpoints.save(CITY, ALICE, teamKey, "Denied blob checkpoint", deniedArchive, 1_000);
  const runnerVmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const runnerSandbox = createTier1Sandbox(join(runnerRoot, "vms"), runnerVmDirs);
  cleanups.push(() => runnerSandbox.dispose?.());
  await runnerSandbox.ensureSession?.(teamKey, 10_000);
  const runnerVm = [...runnerVmDirs.values()][0];
  if (!runnerVm) throw new Error("expected runner VM");
  writeFileSync(join(runnerVm.workspace, "keep-runner.txt"), "untouched");
  store.upsertComputer({
    computerKey: teamKey,
    city: CITY,
    owner: ALICE,
    scope: "team",
    state: "running",
    vmName: runnerSandbox.vmNameOf?.(teamKey) ?? null,
    homeSeq: saved.seq,
    restorePending: true,
    updatedAt: 1_000,
  });
  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const { runner } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    checkpoints,
    tools: new ToolRegistry(
      createBuiltinTools({ store, storage, getSandbox: () => runnerSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
    ),
    getSandbox: () => runnerSandbox,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "mock-model",
      async chat() {
        return {
          model: "mock-model",
          tokens: 10,
          cut: false,
          text: "",
          calls: [{ id: "w1", type: "function", function: { name: "write", arguments: JSON.stringify({ path: "a.txt", content: "x" }) } }],
        };
      },
    },
    is: () => true,
  });
  cleanups.push(() => runner.dispose());
  const { job: deniedJob } = runner.start(ALICE, { bot: "editor", ask: "Restore denied blob" });
  await runner.drain();
  expect(store.getJob(deniedJob)?.state).toBe("failed");
  expect(readFileSync(join(runnerVm.workspace, "keep-runner.txt"), "utf8")).toBe("untouched");
}, 30_000);

test("mode 0o200 and 0o111 CID blobs restore cleanly over Tier 1 SSH and unreadable files do not crash export staging", async () => {
  const root = tempDir("pol-nonreadable-cid-");
  const src = join(root, "src");
  mkdirSync(join(src, "work"), { recursive: true });
  const writeOnlyBytes = new Uint8Array(randomBytes(72_000));
  const execOnlyBytes = new Uint8Array(randomBytes(74_000));
  const readableBytes = new Uint8Array(randomBytes(76_000));
  writeFileSync(join(src, "work", "write-only.bin"), writeOnlyBytes, { mode: 0o600 });
  writeFileSync(join(src, "work", "exec-only.bin"), execOnlyBytes, { mode: 0o600 });
  const blobMap = new Map<string, Uint8Array>();
  const rawTar = tarZstOfDir(src);
  const lightWithModes = externalizeArchiveCids(rawTar, (bytes) => {
    const cid = Cid.of(RAW, bytes).toString();
    blobMap.set(cid, bytes);
    return { cid, size: bytes.byteLength };
  });
  const stageRewrite = join(root, "rewrite");
  mkdirSync(join(stageRewrite, ".pol"), { recursive: true });
  const manifest = extractArchiveCidManifest(lightWithModes).map((entry) => ({
    ...entry,
    mode: entry.path.endsWith("write-only.bin") ? 0o200 : 0o111,
  }));
  writeFileSync(join(stageRewrite, ".pol", "cid-files.json"), JSON.stringify({ v: 1, files: manifest }), { mode: 0o600 });
  const modeArchive = tarZstOfDir(stageRewrite);

  const vmRoot = join(root, "vms");
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const sandbox = createTier1Sandbox(vmRoot, vmDirs);
  cleanups.push(() => sandbox.dispose?.());

  await sandbox.importWorkspace?.("t1-modes", modeArchive, 15_000, undefined, false, undefined, undefined, false, 15_000, {
    verifyBlob: (entry) => blobMap.has(entry.cid),
    readBlob: (entry) => blobMap.get(entry.cid),
    materializeForDisk: async () => rawTar,
  });

  const vm = [...vmDirs.values()][0];
  if (!vm) throw new Error("expected VM");
  const writeOnlyPath = join(vm.workspace, "work", "write-only.bin");
  const execOnlyPath = join(vm.workspace, "work", "exec-only.bin");
  expect(lstatSync(writeOnlyPath).mode & 0o777).toBe(0o200);
  expect(lstatSync(execOnlyPath).mode & 0o777).toBe(0o111);
  chmodSync(writeOnlyPath, 0o600);
  chmodSync(execOnlyPath, 0o600);
  expect(Buffer.compare(readFileSync(writeOnlyPath), writeOnlyBytes)).toBe(0);
  expect(Buffer.compare(readFileSync(execOnlyPath), execOnlyBytes)).toBe(0);

  chmodSync(writeOnlyPath, 0o200);
  writeFileSync(join(vm.workspace, "work", "readable.bin"), readableBytes, { mode: 0o600 });
  const scriptB64 = /printf %s ([A-Za-z0-9+/=]+) \| base64 -d \| gzip -dc/.exec(EXPORT_WORKSPACE_SH)?.[1];
  if (!scriptB64) throw new Error("expected export stage script payload");
  const stageScript = gunzipSync(Buffer.from(scriptB64, "base64")).toString("utf8");
  const knownFile = join(root, "known-unreadable.json");
  writeFileSync(
    knownFile,
    JSON.stringify([
      {
        path: "work/write-only.bin",
        cid: Cid.of(RAW, writeOnlyBytes).toString(),
        sha256: sha256HexOf(writeOnlyBytes),
        size: writeOnlyBytes.byteLength,
      },
      {
        path: "work/readable.bin",
        cid: Cid.of(RAW, readableBytes).toString(),
        sha256: sha256HexOf(readableBytes),
        size: readableBytes.byteLength,
      },
    ]),
  );
  const packDir = execFileSync(process.execPath, ["--input-type=module", "-e", stageScript], {
    env: {
      ...process.env,
      POL_XFER_WS: vm.workspace,
      POL_XFER_TMP: vm.tmp,
      POL_EXPORT_KNOWN_CIDS: knownFile,
    },
    encoding: "utf8",
  }).trim();
  cleanups.push(() => {
    chmodSync(writeOnlyPath, 0o600);
    rmSync(packDir, { recursive: true, force: true });
  });
  const stagedManifest = JSON.parse(readFileSync(join(packDir, ".pol", "cid-files.json"), "utf8")) as {
    files: WorkspaceCidFileEntry[];
  };
  expect(stagedManifest.files.map((e) => e.path)).toEqual(["work/readable.bin"]);
  expect(existsSync(join(packDir, "work", "write-only.bin"))).toBe(true);
}, 30_000);

test("externalizeDirectExport keeps blobAccess === denied files inline so Alice checkpoints restore cleanly", async () => {
  const root = tempDir("pol-denied-inline-");
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  cleanups.push(async () => {
    await store.close();
    storage.close();
  });

  const bobSecret = new Uint8Array(randomBytes(82_000));
  const bobCid = (await seedRecordWithBlob(storage, BOB, "me/note", "bob-secret", { title: "Bob Private" }, bobSecret)).toString();
  const aliceOwn = new Uint8Array(randomBytes(84_000));
  const aliceCid = Cid.of(RAW, aliceOwn).toString();

  const unitSrc = join(root, "unit-src");
  mkdirSync(unitSrc, { recursive: true });
  writeFileSync(join(unitSrc, "denied.bin"), bobSecret);
  writeFileSync(join(unitSrc, "allowed.bin"), aliceOwn);
  const unitArchive = tarZstOfDir(unitSrc);
  const partialExt = externalizeArchiveCids(unitArchive, (bytes) =>
    Buffer.compare(bytes, bobSecret) === 0 ? undefined : { cid: Cid.of(RAW, bytes).toString(), size: bytes.byteLength },
  );
  expect(extractArchiveCidManifest(partialExt).map((e) => e.path)).toEqual(["allowed.bin"]);
  const allDenied = externalizeArchiveCids(unitArchive, () => undefined);
  expect(allDenied).toBe(unitArchive);

  const blobs = madeBlobs(storage, "agent");
  const keepBlob = (bytes: Uint8Array) => {
    const cid = blobs.put(bytes, 1_000);
    return { cid: cid.toString(), size: bytes.byteLength };
  };
  const vmRoot = join(root, "vms");
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const sandbox = createTier1Sandbox(vmRoot, vmDirs);
  cleanups.push(() => sandbox.dispose?.());

  const checkpoints = new LocalDiskCheckpointStore(root);
  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));

  let turn = 0;
  let restoredBobEqual = false;
  let restoredAliceEqual = false;
  const { runner } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    checkpoints,
    keepBlob,
    closeSandboxOnDone: true,
    tools: new ToolRegistry(
      createBuiltinTools({ store, storage, keepBlob, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
    ),
    getSandbox: () => sandbox,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "mock-model",
      async chat(req) {
        const last = req.messages.at(-1);
        if (last?.role === "tool") {
          const activeWs = [...vmDirs.values()].at(-1)?.workspace;
          if (turn === 1 && activeWs) {
            mkdirSync(join(activeWs, "bots", "editor", "work"), { recursive: true });
            writeFileSync(join(activeWs, "bots", "editor", "work", "same-as-bob.bin"), bobSecret, { mode: 0o600 });
            writeFileSync(join(activeWs, "bots", "editor", "work", "alice-own.bin"), aliceOwn, { mode: 0o600 });
          } else if (turn === 2 && activeWs) {
            restoredBobEqual = Buffer.compare(readFileSync(join(activeWs, "bots", "editor", "work", "same-as-bob.bin")), bobSecret) === 0;
            restoredAliceEqual = Buffer.compare(readFileSync(join(activeWs, "bots", "editor", "work", "alice-own.bin")), aliceOwn) === 0;
          }
          return { model: "mock-model", tokens: 10, cut: false, text: "Done" };
        }
        turn += 1;
        return {
          model: "mock-model",
          tokens: 10,
          cut: false,
          text: "",
          calls: [
            {
              id: `w_${turn}`,
              type: "function",
              function: { name: "write", arguments: JSON.stringify({ path: `turn-${turn}.txt`, content: String(turn) }) },
            },
          ],
        };
      },
    },
    is: () => true,
  });
  cleanups.push(() => runner.dispose());

  const { job } = runner.start(ALICE, { bot: "editor", ask: "Write files" });
  await runner.drain();
  expect(store.getJob(job)?.state).toBe("done");

  const teamKey = teamComputerKey(CITY, ALICE);
  const ckpt1 = checkpoints.load(CITY, ALICE, teamKey, 1);
  if (!ckpt1) throw new Error("expected team checkpoint 1");
  const refs = extractArchiveCidRefs(ckpt1);
  expect(refs.has(aliceCid)).toBe(true);
  expect(refs.has(bobCid)).toBe(false);

  runner.say(ALICE, job, "Verify files after cold restore");
  await runner.drain();
  expect(store.getJob(job)?.state).toBe("done");
  expect(restoredBobEqual).toBe(true);
  expect(restoredAliceEqual).toBe(true);
}, 30_000);

test("duplicate CID manifest paths are rejected and non-SSH bridgeGet / HTTP exportWorkspace paths reject forged CIDs", async () => {
  const root = tempDir("pol-dup-and-nonssh-");
  const sample = new Uint8Array(randomBytes(70_000));
  const sampleCid = Cid.of(RAW, sample).toString();
  const sampleSha = sha256HexOf(sample);

  const dupDir = join(root, "dup");
  mkdirSync(join(dupDir, ".pol"), { recursive: true });
  writeFileSync(
    join(dupDir, ".pol", "cid-files.json"),
    JSON.stringify({
      v: 1,
      files: [
        { path: "work/a.bin", cid: sampleCid, sha256: sampleSha, size: sample.byteLength, mode: 0o600 },
        { path: "./work//a.bin", cid: sampleCid, sha256: sampleSha, size: sample.byteLength, mode: 0o600 },
      ],
    }),
  );
  const dupArchive = tarZstOfDir(dupDir);
  expect(() => extractArchiveCidManifest(dupArchive)).toThrow(/duplicate/i);

  const server = new WorkspaceTransferServer();
  const gateUrl = "https://gate.test/.well-known/pol-agent-gate";
  await expect(
    executeWorkspacePull(
      join(root, "dup-dst"),
      join(root, "dup-tmp"),
      server.issueWorkspacePull({ jobId: "dup-pull", asker: ALICE, owner: ALICE, archive: dupArchive, gateUrl }),
      (input, init) => server.handle(new Request(String(input), init)),
    ),
  ).rejects.toThrow(/duplicate/i);

  const forgeDir = join(root, "forged");
  mkdirSync(join(forgeDir, ".pol"), { recursive: true });
  writeFileSync(
    join(forgeDir, ".pol", "cid-files.json"),
    JSON.stringify({
      v: 1,
      files: [{ path: "work/stolen.bin", cid: sampleCid, sha256: sampleSha, size: sample.byteLength, mode: 0o600 }],
    }),
  );
  const forgedArchive = tarZstOfDir(forgeDir);

  const bridgeSandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_bridge_forge",
    image: "exeuntu",
    egress: "none",
    fetcher: async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes(".exe.xyz:")) {
        return new Response(forgedArchive, { status: 200, headers: { "content-type": "application/octet-stream" } });
      }
      const body = String(init?.body ?? "");
      if (body.startsWith("ssh-key generate-api-key ")) return Response.json({ token: "exe1_vm_tok" });
      if (body.startsWith("ssh ") && body.includes(".pol-br-")) {
        return new Response(
          `${JSON.stringify({ stdout: Buffer.from("4567\n").toString("base64") })}\n${JSON.stringify({ exit_code: 0 })}`,
          { status: 200, headers: { "content-type": "application/x-ndjson" } },
        );
      }
      if (body.startsWith("ssh ")) {
        return new Response(JSON.stringify({ exit_code: 0 }), { status: 200, headers: { "content-type": "application/x-ndjson" } });
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });
  cleanups.push(() => bridgeSandbox.dispose?.());
  await bridgeSandbox.ensureSession?.("bridge-forge", 10_000);
  await expect(bridgeSandbox.exportWorkspace?.("bridge-forge", 10_000)).rejects.toThrow(/unauthorized CID/i);

  const httpSandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_http_forge",
    image: "exeuntu",
    egress: "none",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("ssh-key ")) return new Response("forbidden", { status: 403, headers: { "x-exe-exit": "1" } });
      if (body.startsWith("ssh ") && body.includes("tar ") && !body.includes("pol-export-")) {
        return new Response(forgedArchive, { status: 200, headers: { "x-exe-exit": "0" } });
      }
      if (body.startsWith("ssh ")) {
        return new Response(JSON.stringify({ exit_code: 0 }), { status: 200, headers: { "content-type": "application/x-ndjson" } });
      }
      return new Response("ok\n", { status: 200, headers: { "x-exe-exit": "0" } });
    },
  });
  cleanups.push(() => httpSandbox.dispose?.());
  await httpSandbox.ensureSession?.("http-forge", 10_000);
  await expect(httpSandbox.exportWorkspace?.("http-forge", 10_000)).rejects.toThrow(/unauthorized CID/i);
}, 30_000);

test("probeVmCidFiles catches FIFO conflicts under merge: true and large CID imports batch mkdir and rm commands", async () => {
  const root = tempDir("pol-fifo-and-batch-");
  const fifoSrc = join(root, "fifo-src");
  mkdirSync(join(fifoSrc, "work"), { recursive: true });
  const blobA = new Uint8Array(randomBytes(70_000));
  writeFileSync(join(fifoSrc, "work", "a.bin"), blobA, { mode: 0o600 });
  const blobMap = new Map<string, Uint8Array>();
  const fifoLight = externalizeArchiveCids(tarZstOfDir(fifoSrc), (bytes) => {
    const cid = Cid.of(RAW, bytes).toString();
    blobMap.set(cid, bytes);
    return { cid, size: bytes.byteLength };
  });
  const fifoFull = tarZstOfDir(fifoSrc);

  const vmRoot = join(root, "vms");
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const execCmds: string[] = [];
  const sandbox = createTier1Sandbox(vmRoot, vmDirs, {
    onExec: (argv) => execCmds.push(argv.join(" ")),
  });
  cleanups.push(() => sandbox.dispose?.());

  await sandbox.ensureSession?.("t1-fifo", 10_000);
  const vm = [...vmDirs.values()][0];
  if (!vm) throw new Error("expected VM");
  mkdirSync(join(vm.workspace, "bots", "alpha", "work"), { recursive: true });
  execFileSync("mkfifo", [join(vm.workspace, "bots", "alpha", "work", "a.bin")]);

  const materializeForDisk = vi.fn(async () => fifoFull);
  await sandbox.importWorkspace?.("t1-fifo", fifoLight, 15_000, undefined, false, undefined, "bots/alpha", true, 15_000, {
    verifyBlob: (entry) => blobMap.has(entry.cid),
    readBlob: (entry) => blobMap.get(entry.cid),
    materializeForDisk,
  });
  expect(materializeForDisk).toHaveBeenCalledTimes(1);
  const alphaEntries = readdirSync(join(vm.workspace, "bots", "alpha"));
  expect(alphaEntries.some((name) => name.startsWith("Recovered-"))).toBe(true);

  const batchManifestDir = join(root, "batch-manifest");
  mkdirSync(join(batchManifestDir, ".pol"), { recursive: true });
  const sharedBytes = new Uint8Array(randomBytes(70_000));
  const sharedCid = Cid.of(RAW, sharedBytes).toString();
  const sharedSha = sha256HexOf(sharedBytes);
  const manyEntries: WorkspaceCidFileEntry[] = Array.from({ length: 45 }, (_, idx) => ({
    path: `d${String(idx).padStart(2, "0")}/f.bin`,
    cid: sharedCid,
    sha256: sharedSha,
    size: sharedBytes.byteLength,
    mode: 0o600,
  }));
  writeFileSync(join(batchManifestDir, ".pol", "cid-files.json"), JSON.stringify({ v: 1, files: manyEntries }), { mode: 0o600 });
  const batchArchive = tarZstOfDir(batchManifestDir);

  execCmds.length = 0;
  let reads = 0;
  await expect(
    sandbox.importWorkspace?.("t1-batch", batchArchive, 20_000, undefined, false, undefined, undefined, false, 20_000, {
      verifyBlob: () => true,
      readBlob: () => {
        reads += 1;
        if (reads === 1) throw new Error("simulated blob read error");
        return sharedBytes;
      },
      materializeForDisk: async () => batchArchive,
    }),
  ).rejects.toThrow(/simulated blob read error/);

  const mkdirCmds = execCmds.filter((cmd) => cmd.includes("mkdir -p "));
  const rmStageCmds = execCmds.filter((cmd) => cmd.includes("rm -f ") && cmd.includes(".pol-stage-"));
  expect(mkdirCmds.length).toBeGreaterThanOrEqual(2);
  expect(rmStageCmds.length).toBeGreaterThanOrEqual(2);
}, 30_000);

test("dirtySharedComputers tracks prepareComputer and stagePendingAttachments on failed turns, and new read-only team jobs preserve restore and branch", async () => {
  const root = tempDir("pol-dirty-and-ro-team-");
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  cleanups.push(async () => {
    await store.close();
    storage.close();
  });

  const blobs = madeBlobs(storage, "agent");
  const keepBlob = (bytes: Uint8Array) => {
    const cid = blobs.put(bytes, 1_000);
    return { cid: cid.toString(), size: bytes.byteLength };
  };

  const vmRoot = join(root, "vms");
  const vmDirs = new Map<string, { readonly workspace: string; readonly tmp: string }>();
  const rawSandbox = createTier1Sandbox(vmRoot, vmDirs);
  const exportCalls: string[] = [];
  const sandbox: SandboxBackend = {
    ...rawSandbox,
    async exportWorkspace(sessionId, timeoutMs, signal, allowNet, transfer, knownCids) {
      exportCalls.push(sessionId);
      return rawSandbox.exportWorkspace!(sessionId, timeoutMs, signal, allowNet, transfer, knownCids);
    },
  };
  cleanups.push(() => sandbox.dispose?.());

  const checkpoints = new LocalDiskCheckpointStore(root);
  const config = Config({});
  const { meter } = memoryQuota(() => 100_000).register(agentMeter(config));
  const slideV1 = new Uint8Array(randomBytes(85_000));
  const slideV2 = new Uint8Array(randomBytes(85_000));
  const steerBytes = new Uint8Array(randomBytes(1024));

  let mode: "seed" | "ro_new" | "mutate_v2" | "branch_check" | "dirty_prepare_fail" | "stage_steer_fail" = "seed";
  let branchedMatchesV1 = false;
  let steerJobId = "";
  let steerSent = false;

  const readOnlyTool = {
    name: "ro_inspect",
    description: "Inspect read-only",
    parameters: { type: "object", properties: {} },
    async execute(_input: Record<string, unknown>, ctx: Parameters<NonNullable<ReturnType<ToolRegistry["get"]>>["execute"]>[1]) {
      await ctx.prepareComputer?.({ readOnly: true });
      return { ok: true };
    },
  };
  const rwPrepareFailTool = {
    name: "rw_prepare_fail",
    description: "Prepare computer read-write then fail",
    parameters: { type: "object", properties: {} },
    async execute(_input: Record<string, unknown>, ctx: Parameters<NonNullable<ReturnType<ToolRegistry["get"]>>["execute"]>[1]) {
      await ctx.prepareComputer?.();
      const activeWs = [...vmDirs.values()].at(-1)?.workspace;
      if (activeWs) writeFileSync(join(activeWs, "bots", "editor", "from-prepare.txt"), "flushed-after-fail");
      return { ok: true };
    },
  };

  const { runner } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    meter,
    checkpoints,
    keepBlob,
    closeSandboxOnDone: false,
    tools: new ToolRegistry([
      ...createBuiltinTools({ store, storage, keepBlob, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
      readOnlyTool,
      rwPrepareFailTool,
    ]),
    getSandbox: () => sandbox,
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "mock-model",
      async chat(req) {
        const last = req.messages.at(-1);
        if (mode === "dirty_prepare_fail") {
          if (last?.role === "tool") throw new Error("boom before checkpoint");
          return {
            model: "mock-model",
            tokens: 10,
            cut: false,
            text: "",
            calls: [{ id: "prep_fail", type: "function", function: { name: "pol_rw_prepare_fail", arguments: "{}" } }],
          };
        }
        if (mode === "stage_steer_fail") {
          if (last?.role === "tool") {
            if (!steerSent) {
              steerSent = true;
              runner.say(ALICE, steerJobId, "Add attachment now", {
                attachments: [{ name: "steer.bin", mime: "application/octet-stream", base64: Buffer.from(steerBytes).toString("base64") }],
              });
              await new Promise((resolve) => setTimeout(resolve, 25));
              return {
                model: "mock-model",
                tokens: 10,
                cut: false,
                text: "",
                calls: [{ id: "ro_after_steer", type: "function", function: { name: "pol_ro_inspect", arguments: "{}" } }],
              };
            }
            throw new Error("boom after staging steer attachment");
          }
          return {
            model: "mock-model",
            tokens: 10,
            cut: false,
            text: "",
            calls: [{ id: "ro_open", type: "function", function: { name: "pol_ro_inspect", arguments: "{}" } }],
          };
        }
        if (last?.role === "tool") {
          const activeWs = [...vmDirs.values()].at(-1)?.workspace;
          if (mode === "seed" && activeWs) {
            mkdirSync(join(activeWs, "bots", "editor", "work"), { recursive: true });
            writeFileSync(join(activeWs, "bots", "editor", "work", "slide.png"), slideV1, { mode: 0o600 });
          } else if (mode === "mutate_v2" && activeWs) {
            writeFileSync(join(activeWs, "bots", "editor", "work", "slide.png"), slideV2, { mode: 0o600 });
          } else if (mode === "branch_check" && activeWs) {
            branchedMatchesV1 = Buffer.compare(readFileSync(join(activeWs, "bots", "editor", "work", "slide.png")), slideV1) === 0;
          }
          return { model: "mock-model", tokens: 10, cut: false, text: "Done" };
        }
        if (mode === "seed" || mode === "mutate_v2") {
          return {
            model: "mock-model",
            tokens: 10,
            cut: false,
            text: "",
            calls: [
              {
                id: `w_${mode}`,
                type: "function",
                function: { name: "write", arguments: JSON.stringify({ path: "m.txt", content: mode }) },
              },
            ],
          };
        }
        return {
          model: "mock-model",
          tokens: 10,
          cut: false,
          text: "",
          calls: [{ id: `ro_${mode}`, type: "function", function: { name: "pol_ro_inspect", arguments: "{}" } }],
        };
      },
    },
    is: () => true,
  });
  cleanups.push(() => runner.dispose());

  const teamKey = teamComputerKey(CITY, ALICE);
  const { job: job1 } = runner.start(ALICE, { bot: "editor", ask: "Seed slide v1" });
  await runner.drain();
  expect(store.getJob(job1)?.state).toBe("done");
  expect(exportCalls).toHaveLength(1);
  expect(store.getComputer(teamKey)?.homeSeq).toBe(1);

  mode = "ro_new";
  const { job: job2 } = runner.start(ALICE, { bot: "editor", continueBot: false, ask: "Read-only on existing team computer" });
  await runner.drain();
  expect(store.getJob(job2)?.state).toBe("done");
  expect(exportCalls).toHaveLength(1);
  expect(store.workspaceVersion(job2, 1)).toBe(1);
  expect(store.getCheckpointState(job2, 1)?.workspaceArchive).toBe(true);

  mode = "mutate_v2";
  runner.say(ALICE, job1, "Overwrite slide with v2");
  await runner.drain();
  expect(store.getJob(job1)?.state).toBe("done");
  expect(store.getComputer(teamKey)?.homeSeq).toBe(2);

  const restored = await runner.restore(ALICE, { job: job2, seq: 1 });
  expect(restored.restoredSeq).toBe(1);

  mode = "branch_check";
  const { job: branched } = runner.start(ALICE, { fromJob: job2, bot: "editor", ask: "Check branched slide" });
  await runner.drain();
  expect(store.getJob(branched)?.state).toBe("done");
  expect(branchedMatchesV1).toBe(true);

  const exportsBeforePrepareFail = exportCalls.length;
  const homeSeqBeforePrepareFail = store.getComputer(teamKey)?.homeSeq ?? 0;
  mode = "dirty_prepare_fail";
  runner.say(ALICE, job1, "Prepare RW then fail");
  await runner.drain();
  expect(store.getJob(job1)?.state).toBe("failed");
  expect(exportCalls.length).toBeGreaterThan(exportsBeforePrepareFail);
  expect((store.getComputer(teamKey)?.homeSeq ?? 0) > homeSeqBeforePrepareFail).toBe(true);

  const exportsBeforeSteerFail = exportCalls.length;
  const homeSeqBeforeSteerFail = store.getComputer(teamKey)?.homeSeq ?? 0;
  mode = "stage_steer_fail";
  steerJobId = job1;
  steerSent = false;
  runner.say(ALICE, job1, "Open VM and accept steer attachment then fail");
  await runner.drain();
  expect(store.getJob(job1)?.state).toBe("failed");
  expect(exportCalls.length).toBeGreaterThan(exportsBeforeSteerFail);
  expect((store.getComputer(teamKey)?.homeSeq ?? 0) > homeSeqBeforeSteerFail).toBe(true);
}, 45_000);
