import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createSession } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createControl } from "./pi-control.ts";

export async function openControlReader(root: string) {
  using source = new DatabaseSync(join(root, "agent", "durable.sqlite"), { readOnly: true });
  const directory = mkdtempSync(join(tmpdir(), "pol-agent-audit-"));
  let dispose: (() => Promise<void>) | undefined;
  async function close() {
    try {
      await dispose?.();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  try {
    const path = join(directory, "durable.sqlite");
    await backup(source, path);
    const storage = await openNodeSqliteStorage(path);
    dispose = () => storage.close(BACKGROUND_CONTEXT);
    const control = createControl(storage, createSession(storage));
    dispose = control.close;
    const records = await control.load();
    return {
      jobs(city: string) {
        return [...records.values()].flatMap(({ job }) => (job?.city === city ? [job] : []));
      },
      eventsAfter: control.events,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
