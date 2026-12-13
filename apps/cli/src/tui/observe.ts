import { lstatSync, watch } from "node:fs";
import { join } from "node:path";
import { TERMINAL_PREFS } from "@pol/command/config-store";

const SETTLE_MS = 160;

function version(path: string) {
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  return file?.isFile() && file.size ? `${file.ino}:${file.mtimeNs}:${file.size}` : "";
}

type Change = "accounts" | "apps" | "defaults";

export function observeDevice(dir: string, busy: () => boolean, notify: (changes: Set<Change>) => Promise<void>) {
  const files = new Map<string, Change>([
    ["keys-pol-keys.sqlite", "accounts"],
    ["keys-pol-keys.sqlite-wal", "accounts"],
    ["cli-apps.json", "apps"],
    ["config.json", "defaults"],
    [TERMINAL_PREFS, "defaults"],
  ]);
  const versions = new Map<string, string>();
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let stopped = false;
  function schedule() {
    if (!timer && !stopped) timer = setTimeout(check, SETTLE_MS);
  }
  function snapshot() {
    const changes = new Set<Change>();
    for (const [name, kind] of files) {
      const next = version(join(dir, name));
      if (versions.get(name) !== next) changes.add(kind);
      versions.set(name, next);
    }
    return changes;
  }
  async function check() {
    timer = undefined;
    if (running || busy()) return schedule();
    running = true;
    try {
      const changes = snapshot();
      if (changes.size) await notify(changes);
    } catch {
      versions.clear();
    } finally {
      running = false;
    }
  }
  let watcher: ReturnType<typeof watch> | undefined;
  function stop() {
    stopped = true;
    clearTimeout(timer);
    watcher?.close();
  }
  try {
    snapshot();
    watcher = watch(dir, { persistent: false }, (_, file) => {
      if (!file || files.has(file)) schedule();
    });
    watcher.on("error", stop);
  } catch {
    stop();
  }
  return stop;
}
