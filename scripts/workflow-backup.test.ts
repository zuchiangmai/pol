import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { openKernel } from "../packages/svc-workflow/src/kernel/index.ts";
import { RegistryStore } from "../packages/svc-workflow/src/store.ts";

const city = "did:zu:example";

function backup(...args: string[]) {
  return execFileSync(process.execPath, [join(import.meta.dirname, "data-backup.ts"), ...args], {
    encoding: "utf8",
    stdio: "pipe",
  }).trim();
}

function checkWriter(path: string) {
  const owner = new DatabaseSync(`${path}.owner.sqlite`, { timeout: 0 });
  try {
    expect(() => owner.exec("BEGIN IMMEDIATE")).toThrow(/database is locked/);
  } finally {
    owner.close();
  }
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    expect(db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()).toMatchObject({ busy: 0 });
  } finally {
    db.close();
  }
  expect(() => openKernel(path, city)).toThrow(expect.objectContaining({ code: "WF_DB_BUSY" }));
}

function check(dir: string) {
  for (const file of ["board.sqlite", "workflow.sqlite"]) {
    const db = new DatabaseSync(join(dir, file), { readOnly: true });
    try {
      expect(db.prepare("PRAGMA integrity_check").get()?.integrity_check).toBe("ok");
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  }
}

test("the stock backup CLI copies and restores a live city board without releasing its workflow writer", () => {
  const root = mkdtempSync(join(tmpdir(), "city-work-backup-"));
  const data = join(root, "data");
  const path = join(data, "workflow.sqlite");
  const copy = join(root, "copy");
  const restored = join(root, "restored");
  const kernel = openKernel(path, city);
  const board = new RegistryStore(join(data, "board.sqlite"), city);
  try {
    const flow = kernel.publish({
      requestId: "publish",
      name: "Review slides",
      actor: "did:zu:coordinator",
      stages: [{ kind: "agent", id: "slides", title: "Check slides", prompt: "Match slides to the recording." }],
    });
    const task = kernel.create({ ...flow, requestId: "task", title: "Match", input: "public-replay" });
    board.put("receipt", "assignment", task.id);
    checkWriter(path);
    backup("copy", data, copy);
    check(copy);
    expect(existsSync(join(copy, "workflow.sqlite.owner.sqlite"))).toBe(false);
    expect(statSync(join(copy, "workflow.sqlite")).mode & 0o777).toBe(0o600);
    const cloned = openKernel(join(copy, "workflow.sqlite"), city);
    try {
      expect(cloned.get(task.id)).toEqual(task);
    } finally {
      cloned.close();
    }
    const snapshot = backup("run", data, join(root, "snapshots")).split("\n").at(-1);
    if (!snapshot) throw new Error("Missing workflow snapshot");
    backup("verify", snapshot, data);
    backup("restore", snapshot, restored);
    backup("verify", snapshot, restored);
    check(restored);
    expect(existsSync(join(restored, "workflow.sqlite.owner.sqlite"))).toBe(false);
    checkWriter(path);
    expect(() => kernel.prepare(task.id, task.revision + 1)).toThrow(expect.objectContaining({ code: "WF_STALE_REVISION" }));
    checkWriter(path);
    kernel.prepare(task.id, task.revision);
    board.put("receipt", "assignment", "later");
    const recovered = openKernel(join(restored, "workflow.sqlite"), city);
    const registry = new RegistryStore(join(restored, "board.sqlite"), city);
    try {
      expect(registry.get("receipt", "assignment")).toBe(task.id);
      expect(recovered.get(task.id)).toEqual(task);
      expect(recovered.prepare(task.id, task.revision).taskId).toBe(task.id);
    } finally {
      registry.close();
      recovered.close();
    }
  } finally {
    board.close();
    kernel.close();
    rmSync(root, { recursive: true, force: true });
  }
});
