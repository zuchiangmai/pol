import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { runCommandCli, runResumeCli } from "../src/command.ts";
import { runDaemonCli } from "../src/daemon.ts";
import { captureIo, dir, runPol, trackDir } from "./daemon-harness.ts";

test("warm --daemon and POL_DAEMON=1 execute identity -> notes -> shaping -> pass -> vault rotateKey -> resume", async () => {
  const warmDir = trackDir(mkdtempSync(join(tmpdir(), "pol-d-warm-")));
  const started = runPol(["daemon", "start", "--dir", warmDir, "--local", "--json"]);
  expect(started.status, started.stderr).toBe(0);
  const startData = JSON.parse(started.stdout) as { data: { pid: number } };

  const idCreated = runPol(["identity", "create", "--name", "Alice", "--local", "--daemon", "--json", "--dir", warmDir]);
  expect(idCreated.status, idCreated.stderr).toBe(0);
  const idJson = JSON.parse(idCreated.stdout) as { ok: boolean; data: { did: string; name: string } };
  expect(idJson.ok).toBe(true);
  expect(idJson.data.did).toMatch(/^did:zu:/);
  expect(idJson.data.name).toBe("alice");

  const wrote = captureIo();
  expect(
    await runCommandCli(
      ["notes", "write", "--text", "Warm daemon note", "--local", "--daemon", "--idempotency-key", "warm-k1", "--json", "--dir", warmDir],
      wrote.io,
    ),
  ).toBe(0);
  expect(JSON.parse(wrote.out[0] ?? "{}")).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });

  const envBackup = process.env.POL_DAEMON;
  process.env.POL_DAEMON = "1";
  try {
    const wroteStdin = captureIo({ readStdin: () => JSON.stringify({ text: "Second warm note" }) });
    expect(await runCommandCli(["notes", "write", "--input", "-", "--local", "--json", "--dir", warmDir], wroteStdin.io)).toBe(0);
    expect(JSON.parse(wroteStdin.out[0] ?? "{}")).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });
  } finally {
    if (envBackup === undefined) delete process.env.POL_DAEMON;
    else process.env.POL_DAEMON = envBackup;
  }

  const listed = runPol(["notes", "list", "--local", "--daemon", "--fields", "text,key", "--json", "--dir", warmDir]);
  expect(listed.status, listed.stderr).toBe(0);
  const listedJson = JSON.parse(listed.stdout) as { ok: boolean; data: { notes: { key: string; text: string }[] } };
  expect(listedJson.ok).toBe(true);
  expect(listedJson.data.notes).toHaveLength(2);
  expect(listedJson.data.notes.map((n) => n.text).sort()).toEqual(["Second warm note", "Warm daemon note"]);
  expect(Object.keys(listedJson.data.notes[0] ?? {}).sort()).toEqual(["key", "text"]);

  const readOnlyPass = JSON.stringify({ type: "cap/grant", allow: ["notes.list"] });
  const passDenied = captureIo();
  expect(
    await runCommandCli(
      ["notes", "write", "--text", "Blocked", "--local", "--daemon", "--pass", readOnlyPass, "--json", "--dir", warmDir],
      passDenied.io,
    ),
  ).toBe(1);
  expect(JSON.parse(passDenied.out[0] ?? "{}")).toMatchObject({ ok: false, error: { code: "forbidden" } });

  const passAllowed = captureIo();
  expect(
    await runCommandCli(["notes", "list", "--local", "--daemon", "--pass", readOnlyPass, "--json", "--dir", warmDir], passAllowed.io),
  ).toBe(0);

  const rotate = captureIo();
  expect(await runCommandCli(["vault", "rotateKey", "--local", "--daemon", "--json", "--dir", warmDir], rotate.io)).toBe(1);
  const rotateJson = JSON.parse(rotate.out[0] ?? "{}") as {
    ok: boolean;
    error: { code: string };
    approval?: { token: string };
  };
  expect(rotateJson.ok).toBe(false);
  expect(rotateJson.error.code).toBe("needs_approval");
  expect(typeof rotateJson.approval?.token).toBe("string");

  const resumed = captureIo();
  expect(await runResumeCli([rotateJson.approval?.token ?? "", "--dir", warmDir, "--json"], resumed.io)).toBe(0);
  expect(JSON.parse(resumed.out[0] ?? "{}")).toMatchObject({ ok: true, data: { currentKv: 2 } });

  const yesRotate = captureIo();
  expect(await runCommandCli(["vault", "rotateKey", "--local", "--yes", "--daemon", "--json", "--dir", warmDir], yesRotate.io)).toBe(0);
  expect(JSON.parse(yesRotate.out[0] ?? "{}")).toMatchObject({ ok: true, data: { currentKv: 3 } });

  const ttySkip = captureIo({ isTTY: true });
  expect(await runCommandCli(["notes", "list", "--local", "--daemon", "--dir", warmDir], ttySkip.io)).toBe(0);
  expect(ttySkip.out.join("\n")).toContain("Warm daemon note");

  const cityMismatch = captureIo();
  expect(
    await runCommandCli(
      ["notes", "list", "--local", "--daemon", "--city", "did:zu:city00000000000000000099", "--json", "--dir", warmDir],
      cityMismatch.io,
    ),
  ).toBe(0);
  expect(JSON.parse(cityMismatch.out[0] ?? "{}")).toMatchObject({ ok: true });

  const statusAfter = captureIo();
  expect(await runDaemonCli(["status", "--dir", warmDir, "--json"], statusAfter.io)).toBe(0);
  expect(JSON.parse(statusAfter.out[0] ?? "{}")).toMatchObject({ ok: true, data: { running: true, pid: startData.data.pid } });
}, 60_000);

test("warm daemon dispatch beats cold latency and falls back transparently after stop", async () => {
  const warmDir = trackDir(mkdtempSync(join(tmpdir(), "pol-d-lat-")));
  expect(await runDaemonCli(["start", "--dir", warmDir, "--local", "--json"], captureIo().io)).toBe(0);
  expect(
    await runCommandCli(["identity", "create", "--name", "Alice", "--local", "--daemon", "--json", "--dir", warmDir], captureIo().io),
  ).toBe(0);
  expect(
    await runCommandCli(["notes", "write", "--text", "Latency note", "--local", "--daemon", "--json", "--dir", warmDir], captureIo().io),
  ).toBe(0);

  const warmSamples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const cap = captureIo();
    const t0 = performance.now();
    const code = await runCommandCli(["notes", "list", "--local", "--daemon", "--json", "--dir", warmDir], cap.io);
    const dt = performance.now() - t0;
    expect(code).toBe(0);
    warmSamples.push(dt);
  }
  const warmMedianMs = [...warmSamples].sort((a, b) => a - b)[2] ?? 0;

  const coldCap = captureIo();
  const coldT0 = performance.now();
  expect(await runCommandCli(["notes", "list", "--local", "--json", "--dir", warmDir], coldCap.io)).toBe(0);
  const coldInProcMs = performance.now() - coldT0;

  expect(warmMedianMs).toBeLessThan(coldInProcMs);
  expect(warmMedianMs).toBeLessThan(50);

  const subWarmT0 = performance.now();
  const subWarm = runPol(["notes", "list", "--local", "--daemon", "--json", "--dir", warmDir]);
  const subWarmMs = performance.now() - subWarmT0;
  expect(subWarm.status, subWarm.stderr).toBe(0);

  const stopped = runPol(["daemon", "stop", "--dir", warmDir, "--json"]);
  expect(stopped.status).toBe(0);

  const subColdT0 = performance.now();
  const subCold = runPol(["notes", "list", "--local", "--daemon", "--json", "--dir", warmDir]);
  const subColdMs = performance.now() - subColdT0;
  expect(subCold.status, subCold.stderr).toBe(0);
  expect(subWarmMs).toBeLessThan(subColdMs);

  const fallbackJson = JSON.parse(subCold.stdout) as { ok: boolean; data: { notes: { text: string }[] } };
  expect(fallbackJson.ok).toBe(true);
  expect(fallbackJson.data.notes).toHaveLength(1);
  expect(fallbackJson.data.notes[0]?.text).toBe("Latency note");
}, 60_000);

test("daemon serializes concurrent warm requests safely without SQLite contention", async () => {
  const started = captureIo();
  expect(await runDaemonCli(["start", "--dir", dir, "--local", "--json"], started.io)).toBe(0);

  const created = await runCommandCli(
    ["identity", "create", "--name", "Alice", "--local", "--daemon", "--json", "--dir", dir],
    captureIo().io,
  );
  expect(created).toBe(0);

  const writes = await Promise.all(
    Array.from({ length: 6 }, (_, idx) => {
      const cap = captureIo();
      return runCommandCli(["notes", "write", "--text", `Concurrent-${idx}`, "--local", "--daemon", "--json", "--dir", dir], cap.io).then(
        (code) => ({ code, out: cap.out.join("\n") }),
      );
    }),
  );
  for (const res of writes) {
    expect(res.code).toBe(0);
    expect(JSON.parse(res.out)).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });
  }

  const listCap = captureIo();
  expect(await runCommandCli(["notes", "list", "--local", "--daemon", "--json", "--dir", dir], listCap.io)).toBe(0);
  const listJson = JSON.parse(listCap.out.join("\n")) as { ok: boolean; data: { notes: { text: string }[] } };
  expect(listJson.ok).toBe(true);
  expect(listJson.data.notes).toHaveLength(6);
}, 30_000);
