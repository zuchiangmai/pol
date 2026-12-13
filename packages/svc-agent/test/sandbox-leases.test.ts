import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { exeDevSandbox } from "../src/sandbox.ts";
import { SandboxLeases } from "../src/sandbox-leases.ts";

const orphan = "pol-sbx-123456abcdef";
const vm = (name: string, at: number) => ({
  vm_name: name,
  created_at: new Date(at).toISOString(),
  tags: ["pol-sbx"],
  type: "pool",
  pool_name: "pol",
  status: "running",
});

test("an expired boot is reaped only with a matching city, creation time, tag, pool and generated name", async () => {
  const db = new DatabaseSync(":memory:");
  let now = Date.now();
  const start = now;
  const clock = () => now;
  const old = new SandboxLeases(db, "city", clock);
  const names = [
    orphan,
    "pol-sbx-123456abcdef0",
    "pol-sbx-222222222222",
    "pol-sbx-333333333333",
    "pol-sbx-444444444444",
    "pol-sbx-555555555555",
    "pol-sbx-666666666666",
    "pol-sbx-777777777777",
  ];
  for (const n of names) old.begin(n);
  new SandboxLeases(db, "other", clock).begin("pol-sbx-aaaaaaaaaaaa");
  const live = new SandboxLeases(db, "city", clock);
  live.begin("pol-sbx-bbbbbbbbbbbb");
  const leases = new SandboxLeases(db, "city", clock);
  let attempts = 0;
  const calls: string[] = [];
  const backend = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "test",
    image: "image",
    egress: "none",
    baseVm: "pol-sbx-666666666666",
    pool: "pol",
    leases,
    async fetcher(_url, init) {
      const cmd = String(init?.body);
      calls.push(cmd);
      if (cmd === "ls --json")
        return Response.json({
          vms: [
            vm(orphan, start),
            vm("pol-sbx-123456abcdef0", start),
            { ...vm("pol-sbx-222222222222", start), tags: [] },
            { ...vm("pol-sbx-333333333333", start), type: "standalone" },
            { ...vm("pol-sbx-444444444444", start), pool_name: "default" },
            vm("pol-sbx-555555555555", start - 600000),
            vm("pol-sbx-666666666666", start),
            vm("pol-sbx-888888888888", start),
            vm("pol-sbx-aaaaaaaaaaaa", start),
            vm("pol-sbx-bbbbbbbbbbbb", start),
          ],
        });
      if (++attempts === 1) return new Response("transient failure", { status: 503 });
      return new Response("ok");
    },
  });
  try {
    await backend.reap?.();
    expect(calls).toHaveLength(0);
    for (let i = 0; i < 3; i++) {
      now += 180000;
      live.renew();
      await backend.reap?.();
    }
    expect(calls.filter((c) => c.startsWith("rm "))).toEqual([`rm ${orphan}`, `rm ${orphan}`]);
    expect(leases.expired().some((x) => x.name === "pol-sbx-777777777777")).toBe(false);
  } finally {
    await backend.dispose?.();
    db.close();
  }
});

test("a lost create response is recovered on the next sweep without deleting any untracked guest", async () => {
  const db = new DatabaseSync(":memory:");
  let now = Date.now();
  const created = now;
  const leases = new SandboxLeases(db, "city", () => now);
  const calls: string[] = [];
  let allocated = "";
  const backend = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "test",
    image: "image",
    egress: "none",
    pool: "pol",
    baseVm: "base",
    leases,
    async fetcher(_url, init) {
      const cmd = String(init?.body);
      calls.push(cmd);
      if (cmd.startsWith("cp ")) {
        allocated = cmd.split(" ")[2] ?? "";
        throw new Error("connection closed");
      }
      if (cmd === "ls --json") return Response.json({ vms: [vm(allocated, created), vm(orphan, created)] });
      return new Response("ok");
    },
  });
  try {
    await expect(backend.ensureSession?.("job", 2000)).rejects.toThrow();
    now += 180000;
    await backend.reap?.();
    expect(allocated).toMatch(/^pol-sbx-[0-9a-f]{12}$/);
    expect(calls.filter((c) => c.startsWith("rm "))).toEqual([`rm ${allocated}`]);
  } finally {
    await backend.dispose?.();
    db.close();
  }
});
