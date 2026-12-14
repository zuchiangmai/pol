interface IoMethods {
  $xLock: number;
  $xUnlock: number;
  $xCheckReservedLock: number;
}

type WasmFn = (...a: number[]) => number;

export interface LockApi {
  oo1: { DB: new (o: { filename: string; flags?: string; vfs?: string }) => { pointer: number; close(): void } };
  capi: {
    sqlite3_file_control(db: number, schema: string, op: number, out: number): number;
    sqlite3_io_methods: new (ptr: number) => IoMethods;
    SQLITE_FCNTL_FILE_POINTER: number;
    SQLITE_LOCK_RESERVED: number;
  };
  wasm: {
    pstack: { pointer: number; allocPtr(): number; restore(p: number): void };
    peekPtr(p: number): number;
    poke32(p: number, v: number): void;
    functionEntry(p: number): WasmFn | undefined;
    installFunction(fn: WasmFn, sig: string): number;
  };
}

const PROBE = "/lock-probe";
const done = new WeakSet<object>();

function ioOf(sqlite3: LockApi, vfs: string, drop: (name: string) => void): IoMethods {
  const { capi, wasm } = sqlite3;
  const probe = new sqlite3.oo1.DB({ filename: `file:${PROBE}`, flags: "c", vfs });
  try {
    const sp = wasm.pstack.pointer;
    try {
      const out = wasm.pstack.allocPtr();
      const rc = capi.sqlite3_file_control(probe.pointer, "main", capi.SQLITE_FCNTL_FILE_POINTER, out);
      if (rc !== 0) throw new Error(`file pointer: ${rc}`);
      const file = wasm.peekPtr(out);
      if (!file) throw new Error("file pointer: null");
      return new capi.sqlite3_io_methods(wasm.peekPtr(file));
    } finally {
      wasm.pstack.restore(sp);
    }
  } finally {
    probe.close();
    drop(PROBE);
  }
}

export function trackReservedLock(sqlite3: LockApi, vfs: string, drop: (name: string) => void): void {
  if (done.has(sqlite3)) return;
  const { capi, wasm } = sqlite3;
  const io = ioOf(sqlite3, vfs, drop);
  const lock = wasm.functionEntry(io.$xLock);
  const unlock = wasm.functionEntry(io.$xUnlock);
  if (!lock || !unlock) throw new Error("lock methods missing");
  const levels = new Map<number, number>();
  io.$xLock = wasm.installFunction((file, level) => {
    const rc = lock(file, level);
    if (rc === 0) levels.set(file, Math.max(level, levels.get(file) ?? 0));
    return rc;
  }, "i(pi)");
  io.$xUnlock = wasm.installFunction((file, level) => {
    const rc = unlock(file, level);
    if (rc === 0) {
      if (level === 0) levels.delete(file);
      else levels.set(file, level);
    }
    return rc;
  }, "i(pi)");
  io.$xCheckReservedLock = wasm.installFunction((file, out) => {
    wasm.poke32(out, (levels.get(file) ?? 0) >= capi.SQLITE_LOCK_RESERVED ? 1 : 0);
    return 0;
  }, "i(pp)");
  done.add(sqlite3);
}
