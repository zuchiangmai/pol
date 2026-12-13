import { expect, test, vi } from "vitest";
import { exeDevSandbox } from "../src/sandbox.ts";

function setup(calls: string[], handle: (s: string) => Promise<Response> | Response, maximum = 4, pool?: string) {
  return exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "test",
    baseVm: "base",
    image: "exeuntu",
    egress: "none",
    maxSessions: maximum,
    ...(pool === undefined ? {} : { pool }),
    async fetcher(_url, init) {
      const s = String(init?.body);
      calls.push(s);
      return handle(s);
    },
  });
}

test.each([undefined, "pol"])("clones, image fallback and short-lived work use the selected pool (%s)", async (pool) => {
  const calls: string[] = [];
  const vm = setup(calls, (s) => (s.startsWith("cp ") ? new Response("VM base not found", { status: 404 }) : new Response("ok")), 4, pool);
  try {
    for (const req of [{ sessionId: "sticky" }, {}]) await vm.exec({ ...req, language: "sh", code: "true", timeoutMs: 2000 });
    const starts = calls.filter((s) => /^(cp|new) /.test(s));
    expect(starts).toHaveLength(4);
    for (const cmd of starts) {
      expect(cmd.match(/--pool=\S+/g)).toEqual([`--pool=${pool ?? "default"}`]);
      expect(cmd).not.toMatch(/--(sandbox|standalone|no-pool)/);
    }
  } finally {
    await vm.dispose?.();
  }
});

test.each(["", " --sandbox", "--standalone", "pol --pool=another", "pool\nnew", "3"])("invalid pool %j blocks launch", async (pool) => {
  const calls: string[] = [];
  const vm = setup(calls, () => new Response("ok"), 4, pool);
  try {
    await expect(vm.ensureSession?.("refused", 2000)).rejects.toThrow(/pool/i);
    expect(calls).toHaveLength(0);
  } finally {
    await vm.dispose?.();
  }
});

test("a paused session owns its slot while the provider is resuming it", async () => {
  const calls: string[] = [];
  let markReady!: () => void;
  const ready = new Promise<void>((done) => {
    markReady = done;
  });
  let resume!: () => void;
  const resumed = new Promise<void>((done) => {
    resume = done;
  });
  const backend = setup(
    calls,
    async (cmd) => {
      if (cmd.startsWith("resume ")) {
        markReady();
        await resumed;
      }
      return new Response("ok");
    },
    1,
  );
  try {
    await backend.ensureSession?.("a", 5000);
    await backend.pauseSession?.("a");
    const resuming = backend.ensureSession?.("a", 5000);
    await ready;
    const other = backend.ensureSession?.("b", 5000);
    resume();
    await resuming;
    await expect(other).rejects.toMatchObject({ name: "SandboxCapacityError" });
    expect(backend.hasSession?.("a")).toBe(true);
    expect(backend.hasSession?.("b")).toBe(false);
    expect(calls.some((cmd) => cmd.startsWith("rm "))).toBe(false);
  } finally {
    resume();
    await backend.dispose?.();
  }
});

test.each<[number, string]>([
  [422, "VM limit reached"],
  [429, "too many requests"],
  [503, "insufficient capacity"],
])("pool pressure cannot trigger a second boot or reveal provider text (%i)", async (status, detail) => {
  const calls: string[] = [];
  const vm = setup(calls, () => new Response(`${detail} untrusted detail`, { status }));
  try {
    const go = vm.exec({ sessionId: "waiting", language: "sh", code: "true", timeoutMs: 5000 });
    await expect(go).rejects.toMatchObject({ name: "SandboxCapacityError" });
    expect(calls).toHaveLength(1);
  } finally {
    await vm.dispose?.();
  }
});

test("capacity from a file transfer or a command never passes provider output to the job", async () => {
  const calls: string[] = [];
  let fail = false;
  const vm = setup(calls, (cmd) =>
    cmd.startsWith("ssh ") && fail ? new Response("private provider text", { status: 429 }) : new Response("ok"),
  );
  try {
    await vm.ensureSession?.("busy", 4000);
    fail = true;
    await expect(vm.stageFiles?.("busy", [{ path: "marker", bytes: Buffer.from("ok") }], 4000)).rejects.toMatchObject({
      name: "SandboxCapacityError",
    });
    await expect(vm.exec({ sessionId: "busy", code: "true", language: "sh", timeoutMs: 4000 })).rejects.toMatchObject({
      name: "SandboxCapacityError",
    });
    expect(calls.filter((cmd) => cmd.startsWith("cp "))).toHaveLength(1);
  } finally {
    await vm.dispose?.();
  }
});

test("permanent denials cannot start a different VM or be mistaken for a busy pool", async () => {
  const calls: string[] = [];
  const vm = setup(calls, () => new Response("forbidden: account data", { status: 403 }));
  await expect(vm.exec({ sessionId: "blocked", language: "sh", code: "true", timeoutMs: 5000 })).rejects.toThrow(
    "Couldn’t start the cloud computer",
  );
  expect(calls).toHaveLength(1);
});

test("a second user cannot evict an active session or oversubscribe a pending boot", async () => {
  const calls: string[] = [];
  let resolve!: () => void;
  const firstCommand = new Promise<void>((done) => {
    resolve = done;
  });
  let release!: () => void;
  const deferred = new Promise<void>((done) => {
    release = done;
  });
  const vm = setup(
    calls,
    async (s) => {
      if (s.startsWith("cp ")) {
        resolve();
        await deferred;
      }
      return new Response("ok");
    },
    1,
  );
  try {
    const first = vm.exec({ sessionId: "first", language: "sh", code: "true", timeoutMs: 5000 });
    await firstCommand;
    const second = vm.exec({ sessionId: "second", language: "sh", code: "true", timeoutMs: 5000 });
    release();
    await expect(second).rejects.toMatchObject({ name: "SandboxCapacityError" });
    await first;
    expect(calls.some((s) => s.startsWith("rm "))).toBe(false);
  } finally {
    release();
    await vm.dispose?.();
  }
});

test("export of an evicted workspace never creates a blank replacement", async () => {
  const calls: string[] = [];
  const vm = setup(calls, () => new Response("ok"));
  try {
    await expect(vm.exportWorkspace?.("gone", 5000)).rejects.toThrow();
    expect(calls).toEqual([]);
  } finally {
    await vm.dispose?.();
  }
});

test("active work remains pinned between tool calls, while a paused approval still expires", async () => {
  vi.useFakeTimers();
  const calls: string[] = [];
  const backend = setup(calls, () => new Response("ok"), 1);
  try {
    await backend.ensureSession?.("active", 5000);
    await vi.advanceTimersByTimeAsync(650000);
    expect(backend.hasSession?.("active")).toBe(true);
    await expect(backend.ensureSession?.("another", 5000)).rejects.toMatchObject({ name: "SandboxCapacityError" });
    await expect(backend.exec({ language: "sh", code: "true", timeoutMs: 5000 })).rejects.toMatchObject({ name: "SandboxCapacityError" });
    await backend.pauseSession?.("active");
    await vi.advanceTimersByTimeAsync(650000);
    expect(backend.hasSession?.("active")).toBe(false);
    expect(calls.filter((cmd) => cmd.startsWith("rm "))).toHaveLength(1);
  } finally {
    await backend.dispose?.();
    vi.useRealTimers();
  }
});

test("transient inventory failures cannot be interpreted as a lost working folder", async () => {
  const calls: string[] = [];
  let missing = false;
  const backend = setup(calls, (cmd) => {
    if (cmd === "ls --json") return missing ? Response.json({ vms: [] }) : new Response("busy", { status: 503 });
    return new Response("ok");
  });
  try {
    await backend.ensureSession?.("active", 5000);
    await expect(backend.checkSession?.("active", 5000)).rejects.toMatchObject({ name: "SandboxCapacityError" });
    expect(backend.hasSession?.("active")).toBe(true);
    missing = true;
    expect(await backend.checkSession?.("active", 5000)).toBe(false);
    await expect(backend.exportWorkspace?.("active", 5000)).rejects.toThrow("no longer available");
    await backend.ensureSession?.("active", 5000);
    expect(calls.filter((cmd) => cmd.startsWith("cp "))).toHaveLength(2);
    expect(calls.filter((cmd) => cmd.startsWith("rm "))).toHaveLength(0);
  } finally {
    await backend.dispose?.();
  }
});

test("a confirmed successful allocation is removed exactly once when it is closed during boot", async () => {
  const calls: string[] = [];
  let resolve!: () => void;
  const firstCommand = new Promise<void>((done) => {
    resolve = done;
  });
  let release!: () => void;
  const deferred = new Promise<void>((done) => {
    release = done;
  });
  const backend = setup(calls, async (cmd) => {
    if (cmd.startsWith("cp ")) {
      resolve();
      await deferred;
    }
    return new Response("ok");
  });
  try {
    const boot = backend.ensureSession?.("closing", 5000);
    await firstCommand;
    const closing = backend.closeSession?.("closing");
    release();
    await expect(boot).rejects.toThrow();
    await closing;
    expect(calls.filter((cmd) => cmd.startsWith("rm "))).toHaveLength(1);
  } finally {
    release();
    await backend.dispose?.();
  }
});
