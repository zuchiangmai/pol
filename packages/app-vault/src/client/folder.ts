// Per-DID isolated (`pod-fs:<did>`) local disk mirroring adapter for `@pol/app-vault/client`.
// Uses `@pol/contract/pod` (`podFsDbName`, `onPodAccountPurge`) so:
// 1. Directory handles never leak across accounts on the same browser.
// 2. Removing an account from the browser synchronously disposes watchers and drops the handle
//    BEFORE browser Pod stores are cleared — leaving OS disk files (`did_zu_<id>/`) 100% intact.
// 3. Reconnecting enforces Pull-Before-Push recovery from `.zu/`.

import { cell, type Source } from "@pol/app-kit/source";
import { LEGACY_VAULT_FS_DB, onPodAccountPurge, podFsDbName } from "@pol/contract/pod";
import type { VaultModel } from "../model.ts";
import type { FolderSyncSnapshot } from "./face.ts";

interface FsWritable {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

interface FsFileHandle {
  readonly kind?: "file";
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FsWritable>;
}

interface FsDirHandle {
  readonly kind?: "directory";
  readonly name: string;
  queryPermission?(opts: { mode: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
  requestPermission?(opts: { mode: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<FsDirHandle>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FsFileHandle>;
  values?(): AsyncIterable<FsFileHandle | FsDirHandle>;
  entries?(): AsyncIterable<[string, FsFileHandle | FsDirHandle]>;
}

type PickerWindow = {
  showDirectoryPicker?: (opts?: { id?: string; mode?: "read" | "readwrite" }) => Promise<FsDirHandle>;
};

const STORE_NAME = "handles";
const HANDLE_KEY = "vault-dir";
const DEBOUNCE_MS = 650;

function isFsDirHandle(val: unknown): val is FsDirHandle {
  return (
    val !== null &&
    typeof val === "object" &&
    typeof (val as { name?: unknown }).name === "string" &&
    typeof (val as { getDirectoryHandle?: unknown }).getDirectoryHandle === "function" &&
    typeof (val as { getFileHandle?: unknown }).getFileHandle === "function"
  );
}

function isFsFileHandle(val: FsFileHandle | FsDirHandle): val is FsFileHandle {
  return val.kind !== "directory" && typeof (val as { getFile?: unknown }).getFile === "function";
}

export function clientDidDir(did: string): string {
  const trimmed = did.trim();
  if (trimmed === "") return "device_local";
  return trimmed.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function clientMimeForExt(ext: string): string {
  const clean = ext.replace(/^\./, "").toLowerCase();
  const map: Readonly<Record<string, string>> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    svg: "image/svg+xml",
    mp3: "audio/mpeg",
    webm: "audio/webm",
    ogg: "audio/ogg",
    wav: "audio/wav",
    m4a: "audio/mp4",
    mp4: "video/mp4",
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    json: "application/json",
  };
  return map[clean] ?? "application/octet-stream";
}

function byteFingerprint(bytes: Uint8Array): string {
  let h = 2166136261;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i] ?? 0;
    h = Math.imul(h, 16777619);
  }
  return `${bytes.length}:${h >>> 0}`;
}

function pickerOf(): PickerWindow["showDirectoryPicker"] {
  return (globalThis as PickerWindow).showDirectoryPicker;
}

function openHandleDb(dbName: string): Promise<IDBDatabase | undefined> {
  if (dbName === "" || typeof indexedDB === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => req.result.close();
        resolve(req.result);
      };
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

async function loadHandleFromDb(dbName: string): Promise<FsDirHandle | undefined> {
  const db = await openHandleDb(dbName);
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      req.onsuccess = () => {
        db.close();
        resolve(isFsDirHandle(req.result) ? req.result : undefined);
      };
      req.onerror = () => {
        db.close();
        resolve(undefined);
      };
    } catch {
      db.close();
      resolve(undefined);
    }
  });
}

async function saveHandleToDb(dbName: string, handle: FsDirHandle | undefined): Promise<void> {
  const db = await openHandleDb(dbName);
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      if (handle) store.put(handle, HANDLE_KEY);
      else store.delete(HANDLE_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function hasLegacyHandleDb(): Promise<boolean> {
  if (typeof indexedDB === "undefined") return false;
  try {
    if (typeof indexedDB.databases === "function") {
      const list = await indexedDB.databases();
      return list.some((d) => d.name === LEGACY_VAULT_FS_DB);
    }
  } catch {
    // Ignore unsupported databases()
  }
  return false;
}

async function resolveVaultDir(root: FsDirHandle, didDir: string, create = true): Promise<FsDirHandle> {
  if (root.name === didDir) return root;
  return root.getDirectoryHandle(didDir, { create });
}

async function tryGetDir(parent: FsDirHandle, seg: string): Promise<FsDirHandle | undefined> {
  try {
    return await parent.getDirectoryHandle(seg, { create: false });
  } catch {
    return undefined;
  }
}

async function fileExistsNonEmpty(root: FsDirHandle, relPath: string): Promise<boolean> {
  try {
    const parts = relPath.split("/").filter((p) => p !== "");
    const fileName = parts.pop();
    if (!fileName) return false;
    let dir = root;
    for (const seg of parts) {
      dir = await dir.getDirectoryHandle(seg, { create: false });
    }
    const fh = await dir.getFileHandle(fileName, { create: false });
    const f = await fh.getFile();
    return f.size > 0;
  } catch {
    return false;
  }
}

async function writeRelativeFile(root: FsDirHandle, relPath: string, bytes: Uint8Array): Promise<void> {
  const parts = relPath.split("/").filter((p) => p !== "");
  const fileName = parts.pop();
  if (!fileName) return;
  let dir = root;
  for (const seg of parts) {
    dir = await dir.getDirectoryHandle(seg, { create: true });
  }
  const fh = await dir.getFileHandle(fileName, { create: true });
  const writable = await fh.createWritable();
  await writable.write(bytes.slice());
  await writable.close();
}

async function listFilesInDir(dir: FsDirHandle | undefined): Promise<FsFileHandle[]> {
  if (!dir) return [];
  const out: FsFileHandle[] = [];
  try {
    if (typeof dir.values === "function") {
      for await (const entry of dir.values()) {
        if (isFsFileHandle(entry)) out.push(entry);
      }
      return out;
    }
    if (typeof dir.entries === "function") {
      for await (const [, entry] of dir.entries()) {
        if (isFsFileHandle(entry)) out.push(entry);
      }
    }
  } catch {
    // Ignore unsupported iteration on partial mocks
  }
  return out;
}

async function readLegacyCar(root: FsDirHandle): Promise<Uint8Array | undefined> {
  try {
    const fh = await root.getFileHandle("vault.car", { create: false }).catch(() => root.getFileHandle("pod.car", { create: false }));
    const file = await fh.getFile();
    if (file.size === 0) return undefined;
    return new Uint8Array(await file.arrayBuffer());
  } catch {
    return undefined;
  }
}

async function readDidFromMeta(vaultDir: FsDirHandle, fallbackDid: string): Promise<string> {
  try {
    const fh = await vaultDir.getFileHandle("did.json", { create: false });
    const file = await fh.getFile();
    const parsed = JSON.parse(await file.text()) as { did?: unknown };
    return typeof parsed.did === "string" && parsed.did !== "" ? parsed.did : fallbackDid;
  } catch {
    return fallbackDid;
  }
}

async function loadSavedHandleForDid(did: string): Promise<FsDirHandle | undefined> {
  if (did === "") return undefined;
  const dbName = podFsDbName(did);
  const direct = await loadHandleFromDb(dbName);
  if (direct) return direct;
  if (!(await hasLegacyHandleDb())) return undefined;
  const legacy = await loadHandleFromDb(LEGACY_VAULT_FS_DB);
  if (!legacy) return undefined;
  const didDir = clientDidDir(did);
  let belongs = legacy.name === didDir;
  if (!belongs) {
    const sub = await resolveVaultDir(legacy, didDir, false).catch(() => undefined);
    if (sub) {
      const metaDid = await readDidFromMeta(sub, did);
      belongs = metaDid === did;
    }
  }
  if (!belongs) return undefined;
  await saveHandleToDb(dbName, legacy);
  await saveHandleToDb(LEGACY_VAULT_FS_DB, undefined);
  return legacy;
}

export interface LiveFolderController {
  readonly source: Source<FolderSyncSnapshot>;
  connect(): Promise<void>;
  reconnect(): Promise<void>;
  syncNow(): Promise<void>;
  disconnect(): Promise<void>;
  dispose(): void;
}

export function createLiveFolderController(model: VaultModel): LiveFolderController {
  const supported = typeof pickerOf() === "function";
  const currentMe = (): string => model.sources.vault.getSnapshot().me;
  const currentDidDir = (): string => clientDidDir(currentMe());

  const state = cell<FolderSyncSnapshot>({
    supported,
    status: supported ? "idle" : "unsupported",
    didDir: currentDidDir(),
    fileCount: 0,
    lastSyncedAt: undefined,
    error: undefined,
  });

  let handle: FsDirHandle | undefined;
  let boundDid = currentMe();
  let offPurge: (() => void) | undefined;
  const writtenImmutable = new Set<string>();
  const writtenMutable = new Map<string, string>();
  const seenSealMtimes = new Map<string, number>();
  let lastMirroredRevision = -1;
  let lastMirroredDidDir = "";
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let syncing = false;
  let disposed = false;

  const setPatch = (patch: Partial<FolderSyncSnapshot>): void => {
    if (disposed) return;
    state.set({ ...state.getSnapshot(), ...patch });
  };

  const resetCaches = (): void => {
    writtenImmutable.clear();
    writtenMutable.clear();
    seenSealMtimes.clear();
    lastMirroredRevision = -1;
    lastMirroredDidDir = "";
  };

  const severImmediately = (): void => {
    disposed = true;
    handle = undefined;
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    resetCaches();
  };

  const rebindPurge = (did: string): void => {
    offPurge?.();
    offPurge = did !== "" ? onPodAccountPurge(did, severImmediately) : undefined;
  };
  rebindPurge(boundDid);

  const writeMirror = async (): Promise<void> => {
    if (!handle || syncing || disposed) return;
    const activeHandle = handle;
    syncing = true;
    const snap = model.sources.vault.getSnapshot();
    const didDir = clientDidDir(snap.me);
    setPatch({ status: "syncing", didDir, error: undefined });
    try {
      const vaultDir = await resolveVaultDir(activeHandle, didDir, true);
      if (disposed || handle !== activeHandle) return;
      const files = await model.buildMirrorFiles({ scope: "mine", includeFiles: true, includeLocalData: true });
      if (disposed || handle !== activeHandle) return;
      for (const f of files) {
        if (disposed || handle !== activeHandle || f.path === ".zu/local/health.seal") continue;
        const cacheKey = `${didDir}/${f.path}`;
        if (f.immutable) {
          if (writtenImmutable.has(cacheKey)) continue;
          if (await fileExistsNonEmpty(vaultDir, f.path)) {
            writtenImmutable.add(cacheKey);
            continue;
          }
          await writeRelativeFile(vaultDir, f.path, f.bytes);
          writtenImmutable.add(cacheKey);
        } else {
          const fp = byteFingerprint(f.bytes);
          if (f.path !== "did.json" && writtenMutable.get(cacheKey) === fp) continue;
          await writeRelativeFile(vaultDir, f.path, f.bytes);
          writtenMutable.set(cacheKey, fp);
          if (f.path.startsWith(".zu/local/")) {
            try {
              const localDir = await tryGetDir(vaultDir, ".zu").then((z) => (z ? tryGetDir(z, "local") : undefined));
              const name = f.path.slice(".zu/local/".length);
              const fh = await localDir?.getFileHandle(name, { create: false });
              const file = await fh?.getFile();
              if (file) seenSealMtimes.set(`${didDir}/${name}`, file.lastModified);
            } catch {
              // Ignore mtime read failures
            }
          }
        }
      }
      lastMirroredRevision = model.sources.vault.getSnapshot().revision;
      lastMirroredDidDir = didDir;
      setPatch({
        status: "active",
        didDir,
        fileCount: files.filter((f) => f.path !== ".zu/local/health.seal").length,
        lastSyncedAt: Date.now(),
        error: undefined,
      });
    } catch (err) {
      setPatch({
        status: "error",
        didDir,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      syncing = false;
    }
  };

  /** Pull-Before-Push: scans `.zu/` and restores verified records/blobs/seals BEFORE writing local state out. */
  const pullExternalAndMirror = async (forceImport = false): Promise<void> => {
    if (!handle || syncing || disposed) return;
    const activeHandle = handle;
    syncing = true;
    const snap = model.sources.vault.getSnapshot();
    const didDir = clientDidDir(snap.me);
    setPatch({ status: "syncing", didDir, error: undefined });

    try {
      const vaultDir = await resolveVaultDir(activeHandle, didDir, true);
      const zuDir = await tryGetDir(vaultDir, ".zu");
      if (zuDir) {
        const known = new Set(snap.knownRecordCids);
        const headersDir = await tryGetDir(zuDir, "headers");
        const headerFiles = await listFilesInDir(headersDir);
        const newHeaders: Uint8Array[] = [];
        for (const fh of headerFiles) {
          if (!fh.name.endsWith(".cbor")) continue;
          const cid = fh.name.slice(0, -5);
          if (!known.has(cid)) {
            const file = await fh.getFile();
            if (file.size > 0) newHeaders.push(new Uint8Array(await file.arrayBuffer()));
          }
        }

        const localDir = await tryGetDir(zuDir, "local");
        const sealFiles = await listFilesInDir(localDir);
        const localSeals: Uint8Array[] = [];
        for (const fh of sealFiles) {
          if (!fh.name.endsWith(".seal") || fh.name === "health.seal") continue;
          const file = await fh.getFile();
          if (file.size === 0) continue;
          const sealKey = `${didDir}/${fh.name}`;
          const prevMtime = seenSealMtimes.get(sealKey) ?? 0;
          if (forceImport || file.lastModified > prevMtime + 50) {
            localSeals.push(new Uint8Array(await file.arrayBuffer()));
            seenSealMtimes.set(sealKey, file.lastModified);
          }
        }

        const bodies = new Map<string, Uint8Array>();
        const blobs: { cid: string; mime: string; bytes: Uint8Array }[] = [];
        const heldMediaCids = new Set(snap.media.items.filter((m) => m.local).map((m) => m.cid));
        if (newHeaders.length > 0 || forceImport) {
          if (newHeaders.length > 0) {
            const bodiesDir = await tryGetDir(zuDir, "bodies");
            for (const fh of await listFilesInDir(bodiesDir)) {
              if (!fh.name.endsWith(".cbor")) continue;
              const bCid = fh.name.slice(0, -5);
              const file = await fh.getFile();
              if (file.size > 0) bodies.set(bCid, new Uint8Array(await file.arrayBuffer()));
            }
          }
          const blobsDir = await tryGetDir(vaultDir, "blobs");
          for (const fh of await listFilesInDir(blobsDir)) {
            const dot = fh.name.lastIndexOf(".");
            const cid = dot > 0 ? fh.name.slice(0, dot) : fh.name;
            const ext = dot > 0 ? fh.name.slice(dot + 1) : "bin";
            if (heldMediaCids.has(cid)) continue;
            const file = await fh.getFile();
            if (file.size > 0) {
              blobs.push({ cid, mime: clientMimeForExt(ext), bytes: new Uint8Array(await file.arrayBuffer()) });
            }
          }
        }

        if (newHeaders.length > 0 || localSeals.length > 0 || blobs.length > 0) {
          const exporterDid = await readDidFromMeta(vaultDir, snap.me);
          await model.importDiskBlocks({
            exporterDid,
            headers: newHeaders,
            bodies,
            blobs,
            localSeals,
          });
        }
      } else if (forceImport) {
        const legacyCar = (await readLegacyCar(vaultDir)) ?? (await readLegacyCar(activeHandle));
        if (legacyCar) {
          await model.importArchive(legacyCar, { syncToCity: true });
        }
      }
    } catch (err) {
      syncing = false;
      setPatch({ status: "error", didDir, error: err instanceof Error ? err.message : String(err) });
      return;
    }

    syncing = false;
    await writeMirror();
  };

  const loadSavedForDid = async (did: string): Promise<void> => {
    if (!supported || disposed || did === "") return;
    const saved = await loadSavedHandleForDid(did);
    if (!saved || disposed || currentMe() !== did) return;
    handle = saved;
    const perm = saved.queryPermission ? await saved.queryPermission({ mode: "readwrite" }) : "granted";
    if (disposed || currentMe() !== did) return;
    if (perm === "granted") {
      setPatch({ status: "active", didDir: clientDidDir(did) });
      await pullExternalAndMirror(false);
    } else {
      setPatch({ status: "needs-permission", didDir: clientDidDir(did) });
    }
  };

  const scheduleMirror = (): void => {
    if (disposed) return;
    const snap = model.sources.vault.getSnapshot();
    if (snap.me !== boundDid) {
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      handle = undefined;
      resetCaches();
      boundDid = snap.me;
      rebindPurge(boundDid);
      setPatch({
        status: supported ? "idle" : "unsupported",
        didDir: clientDidDir(boundDid),
        fileCount: 0,
        lastSyncedAt: undefined,
        error: undefined,
      });
      void loadSavedForDid(boundDid);
      return;
    }
    const didDir = clientDidDir(snap.me);
    if (state.getSnapshot().didDir !== didDir) {
      setPatch({ didDir });
    }
    if (state.getSnapshot().status !== "active") return;
    if (snap.revision === lastMirroredRevision && didDir === lastMirroredDidDir) return;
    if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void writeMirror();
    }, DEBOUNCE_MS);
  };

  const unsubVault = model.sources.vault.subscribe(scheduleMirror);

  const onWindowFocus = (): void => {
    if (!disposed && state.getSnapshot().status === "active") {
      void pullExternalAndMirror(false);
    }
  };
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("focus", onWindowFocus);
  }

  void loadSavedForDid(boundDid);

  return {
    source: state,

    async connect() {
      const picker = pickerOf();
      if (!picker) throw new Error("当前浏览器不支持本机磁盘直连，请使用 .car 导入与导出。");
      const picked = await picker({ id: "pol-vault", mode: "readwrite" });
      if (disposed) return;
      handle = picked;
      resetCaches();
      const me = currentMe();
      if (me !== "") await saveHandleToDb(podFsDbName(me), picked);
      setPatch({ status: "active", didDir: currentDidDir(), error: undefined });
      await pullExternalAndMirror(true);
    },

    async reconnect() {
      if (!handle) {
        await this.connect();
        return;
      }
      const perm = handle.requestPermission ? await handle.requestPermission({ mode: "readwrite" }) : "granted";
      if (perm !== "granted") {
        setPatch({ status: "needs-permission", error: "未授予磁盘读写权限。" });
        return;
      }
      setPatch({ status: "active", didDir: currentDidDir(), error: undefined });
      await pullExternalAndMirror(true);
    },

    async syncNow() {
      if (!handle || disposed) return;
      await pullExternalAndMirror(true);
    },

    async disconnect() {
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      handle = undefined;
      resetCaches();
      const me = currentMe();
      if (me !== "") await saveHandleToDb(podFsDbName(me), undefined);
      setPatch({
        status: supported ? "idle" : "unsupported",
        didDir: currentDidDir(),
        fileCount: 0,
        lastSyncedAt: undefined,
        error: undefined,
      });
    },

    dispose() {
      severImmediately();
      offPurge?.();
      offPurge = undefined;
      unsubVault();
      if (typeof globalThis.removeEventListener === "function") {
        globalThis.removeEventListener("focus", onWindowFocus);
      }
    },
  };
}
