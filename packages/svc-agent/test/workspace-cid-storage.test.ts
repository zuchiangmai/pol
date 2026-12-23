import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { madeBlobs, Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { Cid, RAW } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { exeDevSandbox, type SandboxBackend, type SandboxDirectCidTransfer } from "../src/sandbox.ts";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import {
  executeWorkspacePull,
  externalizeArchiveCids,
  extractArchiveCidManifest,
  extractArchiveCidRefs,
  sha256HexOf,
  type WorkspaceCidFileEntry,
  WorkspaceTransferServer,
} from "../src/workspace-transfer.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tarZstOfDir(dir: string): Uint8Array {
  const tar = execFileSync("tar", ["-cf", "-", "-C", dir, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    maxBuffer: 64 * 1024 * 1024,
  });
  return new Uint8Array(zstdCompressSync(tar));
}

function createTier1Sandbox(
  vmRoot: string,
  vmDirs: Map<string, { readonly workspace: string; readonly tmp: string }>,
  opts?: {
    readonly missingDaemon?: boolean;
    readonly onWriteFile?: (path: string, bytes: number) => void;
    readonly onExec?: (argv: readonly string[]) => void;
    readonly forgeExport?: () => Uint8Array | undefined;
    readonly partsOut?: string[];
  },
) {
  const okReply = (text = "ok\n") => new Response(text, { status: 200, headers: { "x-exe-exit": "0" } });
  const deniedReply = () => new Response("command not allowed by token permissions", { status: 403, headers: { "x-exe-exit": "1" } });
  const ndjsonReply = () =>
    new Response(JSON.stringify({ exit_code: 0 }), {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });

  return exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_cid_tier1_tok",
    image: "exeuntu",
    egress: "none",
    sshIdentityFile: "/tmp/id_ed25519",
    sshKnownHostsFile: "/tmp/known_hosts",
    fetcher: async (_input, init) => {
      const body = String(init?.body ?? "");
      if (body.startsWith("new ")) {
        const vmName = /--name\s+([a-z0-9-]+)/i.exec(body)?.[1] ?? `pol-sbx-${vmDirs.size + 1}`;
        const workspace = join(vmRoot, vmName, "workspace");
        const tmp = join(vmRoot, vmName, "tmp");
        mkdirSync(workspace, { recursive: true });
        mkdirSync(tmp, { recursive: true });
        vmDirs.set(vmName, { workspace, tmp });
        return okReply("created\n");
      }
      if (body.startsWith("ssh-key ")) return deniedReply();
      if (body.startsWith("ssh ")) {
        if (/\| base64 -d (?:\| dd of=|> )/.test(body)) opts?.partsOut?.push(body);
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
      return {
        info: inner.info.bind(inner),
        session: inner.session.bind(inner),
        request: async (op: string, json: Record<string, unknown>, reqOpts?: Parameters<Connection["request"]>[2]) => {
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
