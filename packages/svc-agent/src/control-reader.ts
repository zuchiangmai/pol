import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createSession } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createControl } from "./pi-control.ts";

export async function readControlHistory(root: string, city: string, start: number, end: number) {
  using source = new DatabaseSync(join(root, "agent", "durable.sqlite"), { readOnly: true });
  const directory = mkdtempSync(join(tmpdir(), "pol-agent-audit-"));
  try {
    const path = join(directory, "durable.sqlite");
    await backup(source, path);
    const storage = await openNodeSqliteStorage(path);
    let close = () => storage.close(BACKGROUND_CONTEXT);
    try {
      const control = createControl(storage, createSession(storage));
      close = control.close;
      return await control.load(undefined, (job) => job.city === city && !!job.taskId && job.createdAt >= start && job.createdAt < end);
    } finally {
      await close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
