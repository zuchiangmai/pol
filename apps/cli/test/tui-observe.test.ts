import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { observeDevice } from "../src/tui/observe.ts";

test("device changes survive a missing directory watcher, an active command and a failed first reload", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-watch-"));
  const dir = join(root, "later");
  let busy = true;
  const reload = vi
    .fn(async (_changes: Set<string>) => true)
    .mockRejectedValueOnce(new Error("Roster still saving"))
    .mockResolvedValueOnce(false);
  vi.useFakeTimers();
  const stop = observeDevice(dir, () => busy, reload);
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, "cli-apps.json"), "{}");
    await vi.advanceTimersByTimeAsync(2500);
    expect(reload).not.toHaveBeenCalled();
    busy = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(reload).toHaveBeenCalledTimes(3);
    expect(reload.mock.calls.map(([changes]) => [...changes])).toEqual([["apps"], ["apps"], ["apps"]]);
    writeFileSync(join(dir, "terminal.json"), "{}");
    await vi.advanceTimersByTimeAsync(2500);
    expect(reload).toHaveBeenLastCalledWith(new Set(["defaults"]));
    stop();
    writeFileSync(join(dir, "cli-apps.json"), '{ "version":2 }');
    await vi.advanceTimersByTimeAsync(5000);
    expect(reload).toHaveBeenCalledTimes(4);
  } finally {
    stop();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});
