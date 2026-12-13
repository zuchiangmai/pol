import { lstatSync, watch } from "node:fs";
import { join } from "node:path";
import { cliAppsFile, TERMINAL_PREFS } from "@pol/command/config-store";

const SETTLE_MS = 160;
const RECONCILE_MS = 2000;

function version(path: string) {
  const file = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  return file?.isFile() && file.size ? `${file.ino}:${file.mtimeNs}:${file.size}` : "";
}

type Change = "accounts" | "apps" | "defaults";

export function observeDevice(
  dir: string,
  busy: () => boolean,
  notify: (changes: Set<Change>) => Promise<boolean>,
  appsKey?: () => string | undefined,
) {
  const files = new Map<string, Change>([
    ["keys-pol-keys.sqlite", "accounts"],
    ["keys-pol-keys.sqlite-wal", "accounts"],
    ["cli-apps.json", "apps"],
    ["config.json", "defaults"],
    [TERMINAL_PREFS, "defaults"],
  ]);
  let versions = new Map<string, string>();
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let stopped = false;
  function schedule() {
    if (!timer && !stopped) timer = setTimeout(check, SETTLE_MS);
  }
  function snapshot() {
    const next = new Map([...files.keys()].map((name) => [name, version(join(dir, name))]));
    const key = appsKey?.();
    if (key) next.set("cli-apps.json", `${key}:${version(join(dir, cliAppsFile(key)))}`);
    return next;
  }
  async function check() {
    timer = undefined;
    if (stopped) return;
    if (running || busy()) return schedule();
    running = true;
    try {
      const next = snapshot();
      const changes = new Set<Change>();
      for (const [name, kind] of files) {
        if (versions.get(name) !== next.get(name)) changes.add(kind);
      }
      if (changes.size && !(await notify(changes))) return schedule();
      versions = next;
    } catch {
      return;
    } finally {
      running = false;
    }
  }
  const reconcile = setInterval(schedule, RECONCILE_MS);
  reconcile.unref();
  let watcher: ReturnType<typeof watch> | undefined;
  try {
    versions = snapshot();
    watcher = watch(dir, { persistent: false }, (_, file) => {
      if (!file || file.startsWith("cli-apps-") || files.has(file)) schedule();
    });
    watcher.on("error", () => watcher?.close());
  } catch {
    watcher?.close();
  }
  return () => {
    stopped = true;
    clearInterval(reconcile);
    clearTimeout(timer);
    watcher?.close();
  };
}
