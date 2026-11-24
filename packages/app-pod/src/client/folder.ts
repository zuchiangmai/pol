// Live local directory mirroring modeled on Logseq Web's Native File System adapter
// (`logseq/logseq` `src/main/frontend/fs/nfs.cljs` & `handler/export.cljs`):
//
// 1. `window.showDirectoryPicker({ mode: "readwrite" })` grants a `FileSystemDirectoryHandle`.
// 2. The handle is structured-cloned into IndexedDB (`pol-pod-fs`) so across browser
//    reloads the folder name is remembered without re-picking.
// 3. Because browsers downgrade directory permissions to `"prompt"` on new sessions,
//    `queryPermission` checks state on boot and `requestPermission` restores write access
//    on one user tap.
// 4. Local Pod changes debounce and write `pod.car`, `pod-readable.json`, `records/...`,
//    and `files/...` via atomic `createWritable()` swap files; external edits to `pod.car`
//    (e.g. synced by Syncthing/iCloud/Git) are detected by `lastModified` on window focus
//    or manual sync and verified into `ctx.store`.

import { cell, type Source } from "@pol/app-kit/source";
import type { PodModel } from "../model.ts";
import type { FolderSyncSnapshot } from "./face.ts";

interface FsWritable {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

interface FsFileHandle {
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<FsWritable>;
}

interface FsDirHandle {
  readonly name: string;
  queryPermission?(opts: { mode: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
  requestPermission?(opts: { mode: "read" | "readwrite" }): Promise<"granted" | "denied" | "prompt">;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<FsDirHandle>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FsFileHandle>;
}

type PickerWindow = {
  showDirectoryPicker?: (opts?: { id?: string; mode?: "read" | "readwrite" }) => Promise<FsDirHandle>;
};

const DB_NAME = "pol-pod-fs";
const STORE_NAME = "handles";
const HANDLE_KEY = "pod-dir";
const DEBOUNCE_MS = 650;

function pickerOf(): PickerWindow["showDirectoryPicker"] {
  return (globalThis as PickerWindow).showDirectoryPicker;
}

function openHandleDb(): Promise<IDBDatabase | undefined> {
  if (typeof indexedDB === "undefined") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

async function loadSavedHandle(): Promise<FsDirHandle | undefined> {
  const db = await openHandleDb();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(HANDLE_KEY);
      req.onsuccess = () => {
        db.close();
        const val = req.result as FsDirHandle | undefined;
        resolve(val && typeof val.name === "string" ? val : undefined);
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

async function saveHandle(handle: FsDirHandle | undefined): Promise<void> {
  const db = await openHandleDb();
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

async function readExistingCar(root: FsDirHandle): Promise<{ readonly bytes: Uint8Array; readonly mtime: number } | undefined> {
  try {
    const fh = await root.getFileHandle("pod.car");
    const file = await fh.getFile();
    if (file.size === 0) return undefined;
    return { bytes: new Uint8Array(await file.arrayBuffer()), mtime: file.lastModified };
  } catch {
    return undefined;
  }
}

export interface LiveFolderController {
  readonly source: Source<FolderSyncSnapshot>;
  connect(): Promise<void>;
  reconnect(): Promise<void>;
  syncNow(): Promise<void>;
  disconnect(): Promise<void>;
  dispose(): void;
}

export function createLiveFolderController(model: PodModel): LiveFolderController {
  const supported = typeof pickerOf() === "function";
  const state = cell<FolderSyncSnapshot>({
    supported,
    status: supported ? "idle" : "unsupported",
    folderName: "",
    fileCount: 0,
    lastSyncedAt: undefined,
    error: undefined,
  });

  let handle: FsDirHandle | undefined;
  let lastWrittenMtime = 0;
  let lastMirroredRevision = -1;
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let syncing = false;
  let disposed = false;

  const setPatch = (patch: Partial<FolderSyncSnapshot>): void => {
    if (disposed) return;
    state.set({ ...state.getSnapshot(), ...patch });
  };

  const writeMirror = async (): Promise<void> => {
    if (!handle || syncing || disposed) return;
    syncing = true;
    setPatch({ status: "syncing", error: undefined });
    try {
      const files = await model.buildMirrorFiles({ scope: "mine", includeFiles: true, includeLocalData: true });
      const writtenHashes = new Map<string, number>();
      for (const f of files) {
        await writeRelativeFile(handle, f.path, f.bytes);
        writtenHashes.set(f.path, f.bytes.length);
      }
      try {
        const carHandle = await handle.getFileHandle("pod.car");
        const carFile = await carHandle.getFile();
        lastWrittenMtime = carFile.lastModified;
      } catch {
        lastWrittenMtime = Date.now();
      }
      lastMirroredRevision = model.sources.pod.getSnapshot().revision;
      setPatch({
        status: "active",
        fileCount: writtenHashes.size,
        lastSyncedAt: Date.now(),
        error: undefined,
      });
    } catch (err) {
      setPatch({
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      syncing = false;
    }
  };

  const pullExternalAndMirror = async (forceImport = false): Promise<void> => {
    if (!handle || syncing || disposed) return;
    const existing = await readExistingCar(handle);
    if (existing && (forceImport || existing.mtime > lastWrittenMtime + 500)) {
      syncing = true;
      setPatch({ status: "syncing", error: undefined });
      try {
        await model.importArchive(existing.bytes, { syncToCity: true });
        lastWrittenMtime = existing.mtime;
      } catch (err) {
        syncing = false;
        setPatch({ status: "error", error: err instanceof Error ? err.message : String(err) });
        return;
      }
      syncing = false;
    }
    await writeMirror();
  };

  const scheduleMirror = (): void => {
    if (disposed || state.getSnapshot().status !== "active") return;
    const rev = model.sources.pod.getSnapshot().revision;
    if (rev === lastMirroredRevision) return;
    if (debounceTimer !== undefined) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void writeMirror();
    }, DEBOUNCE_MS);
  };

  const unsubPod = model.sources.pod.subscribe(scheduleMirror);

  const onWindowFocus = (): void => {
    if (state.getSnapshot().status === "active") {
      void pullExternalAndMirror(false);
    }
  };
  if (typeof globalThis.addEventListener === "function") {
    globalThis.addEventListener("focus", onWindowFocus);
  }

  // Restore persisted handle from IndexedDB if supported.
  if (supported) {
    void loadSavedHandle().then(async (saved) => {
      if (!saved || disposed) return;
      handle = saved;
      const perm = saved.queryPermission ? await saved.queryPermission({ mode: "readwrite" }) : "granted";
      if (perm === "granted") {
        setPatch({ status: "active", folderName: saved.name });
        await pullExternalAndMirror(false);
      } else {
        setPatch({ status: "needs-permission", folderName: saved.name });
      }
    });
  }

  return {
    source: state,

    async connect() {
      const picker = pickerOf();
      if (!picker) throw new Error("当前浏览器不支持本地文件夹实时读写（建议使用 Chrome / Edge / Arc），请使用 .car 导入与导出。");
      const picked = await picker({ id: "pol-pod", mode: "readwrite" });
      handle = picked;
      await saveHandle(picked);
      setPatch({ status: "active", folderName: picked.name, error: undefined });
      await pullExternalAndMirror(true);
    },

    async reconnect() {
      if (!handle) {
        await this.connect();
        return;
      }
      const perm = handle.requestPermission ? await handle.requestPermission({ mode: "readwrite" }) : "granted";
      if (perm !== "granted") {
        setPatch({ status: "needs-permission", error: "未授予文件夹读写权限。" });
        return;
      }
      setPatch({ status: "active", error: undefined });
      await pullExternalAndMirror(true);
    },

    async syncNow() {
      if (!handle) return;
      await pullExternalAndMirror(true);
    },

    async disconnect() {
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      handle = undefined;
      lastWrittenMtime = 0;
      lastMirroredRevision = -1;
      await saveHandle(undefined);
      setPatch({
        status: supported ? "idle" : "unsupported",
        folderName: "",
        fileCount: 0,
        lastSyncedAt: undefined,
        error: undefined,
      });
    },

    dispose() {
      disposed = true;
      if (debounceTimer !== undefined) clearTimeout(debounceTimer);
      unsubPod();
      if (typeof globalThis.removeEventListener === "function") {
        globalThis.removeEventListener("focus", onWindowFocus);
      }
    },
  };
}
