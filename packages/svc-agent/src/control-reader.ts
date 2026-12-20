import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createControl } from "./pi-control.ts";

export async function openControlReader(root: string) {
  using source = new DatabaseSync(join(root, "agent", "durable.sqlite"), { readOnly: true });
  await using pending = new AsyncDisposableStack();
  const directory = mkdtempSync(join(tmpdir(), "pol-agent-audit-"));
  pending.defer(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "durable.sqlite");
  await backup(source, path);
  const control = createControl(await openNodeSqliteStorage(path));
  pending.defer(control.close);
  const records = await control.load();
  const resources = pending.move();
  return {
    jobs(city: string) {
      return [...records.values()].flatMap(({ job }) => (job?.city === city ? [job] : []));
    },
    eventsAfter: control.events,
    close: () => resources.disposeAsync(),
  };
}
