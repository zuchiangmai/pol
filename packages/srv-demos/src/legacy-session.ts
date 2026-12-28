import { join } from "node:path";
import { CollabStore } from "./collab.ts";
import { openDatabase } from "./connection.ts";
import { BotHistoryIndex } from "./history.ts";
import { SqliteMarkdownMemoryStore } from "./memory/index.ts";

const migration = "legacy_host_sqlite_import_v1";

export interface LegacyTarget {
  collab: Pick<CollabStore, "getBot" | "ensureBot" | "getThread" | "createThread" | "appendMessage">;
  memory: Pick<SqliteMarkdownMemoryStore, "readDoc" | "commitDoc">;
  history: Pick<BotHistoryIndex, "indexEntry">;
  updateThread(state: string, created: number, updated: number, id: string): void;
  hasEntry(conversation: number, entry: number): boolean;
}

export function importLegacyTarget(
  dir: string,
  prepare: () => void,
  transfer: (target: LegacyTarget) => void,
  closeSource: () => void,
): boolean {
  const db = openDatabase(join(dir, "demos.sqlite"));
  try {
    db.exec("CREATE TABLE IF NOT EXISTS demos_migrations (name TEXT PRIMARY KEY, completed_at INTEGER NOT NULL) STRICT;");
    if (db.prepare("SELECT 1 FROM demos_migrations WHERE name = ?").get(migration)) return false;
    prepare();
    const collab = new CollabStore(db);
    const memory = new SqliteMarkdownMemoryStore(db);
    const history = new BotHistoryIndex(db);
    return db.transaction(() => {
      const update = db.prepare(
        "UPDATE demos_threads SET state = ?, tokens = 0, is_home = 0, created_at = ?, updated_at = ? WHERE thread_id = ?",
      );
      const exists = db.prepare("SELECT 1 FROM demos_bot_history WHERE conversation_id = ? AND entry_id = ?");
      db.runSync(() =>
        transfer({
          collab: {
            getBot: collab.getBot.bind(collab),
            ensureBot: collab.ensureBot.bind(collab),
            getThread: collab.getThread.bind(collab),
            createThread: collab.createThread.bind(collab),
            appendMessage: collab.appendMessage.bind(collab),
          },
          memory: { readDoc: memory.readDoc.bind(memory), commitDoc: memory.commitDoc.bind(memory) },
          history: { indexEntry: history.indexEntry.bind(history) },
          updateThread: (state, created, updated, id) => {
            update.run(state, created, updated, id);
          },
          hasEntry: (conversation, entry) => exists.get(conversation, entry) !== undefined,
        }),
      );
      db.prepare("INSERT OR REPLACE INTO demos_migrations (name, completed_at) VALUES (?, ?)").run(migration, Date.now());
      return true;
    });
  } finally {
    try {
      closeSource();
    } finally {
      db.close();
    }
  }
}
