import { execFile, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { ExeAPIError, quote, type SSHResult } from "@exedev/sdk";
import { expect, test } from "vitest";
import { createRetryingVm, type FileVM, uploadBundle } from "../deploy/agent-vm/upload-bundle.mjs";

const execFileAsync = promisify(execFile);
const ROOT = join(import.meta.dirname, "..");
const EXEC_LIMIT_BYTES = 64 * 1024;

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function makeResult(exitCode: number, stdoutBytes: Uint8Array, stderrBytes: Uint8Array): SSHResult {
  const decoder = new TextDecoder();
  return {
    exitCode,
    captured: true,
    stdoutBytes,
    stderrBytes,
    get stdout() {
      return decoder.decode(stdoutBytes);
    },
    get stderr() {
      return decoder.decode(stderrBytes);
    },
  };
}

async function runShellCommand(command: string): Promise<SSHResult> {
  try {
    const out = await execFileAsync("sh", ["-c", command], {
      encoding: "buffer",
      maxBuffer: 8 * 1024 * 1024,
    });
    return makeResult(0, new Uint8Array(out.stdout), new Uint8Array(out.stderr));
  } catch (err) {
    const failed = err as { code?: number; stdout?: Buffer; stderr?: Buffer };
    return makeResult(
      typeof failed.code === "number" ? failed.code : 1,
      new Uint8Array(failed.stdout ?? Buffer.alloc(0)),
      new Uint8Array(failed.stderr ?? Buffer.alloc(0)),
    );
  }
}

test("apply.sh delegates bundle upload to upload-bundle.mjs without hand-rolled split chunking", () => {
  const applyPath = join(ROOT, "deploy/agent-vm/apply.sh");
  const source = readFileSync(applyPath, "utf8");
  expect(source).not.toContain("split -b");
  expect(source).not.toContain("for part in");
  expect(source).toContain('EXE_TOKEN="$exe_token" node "$HERE/upload-bundle.mjs" "$VM" "$temp/bundle.tgz" "$STAGE/bundle.tgz"');

  const syntax = spawnSync("bash", ["-n", applyPath], { encoding: "utf8" });
  expect(syntax.status, syntax.stderr).toBe(0);
});

test("uploadBundle streams a >1.3 MB gzipped bundle within 64 KiB exec requests, retries 422 busy, and preserves SHA-256", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "pol-agent-vm-upload-"));
  try {
    const raw = randomBytes(1_400_000);
    const bundleBytes = gzipSync(raw);
    expect(bundleBytes.byteLength).toBeGreaterThan(1_300_000);

    const localFile = join(workDir, "bundle.tgz");
    const remoteDir = join(workDir, "remote-stage");
    const remoteFile = join(remoteDir, "bundle.tgz");
    mkdirSync(remoteDir, { mode: 0o700 });
    writeFileSync(localFile, bundleBytes);
    const expectedHash = sha256(bundleBytes);

    const vmName = "pol-agent-base-preview";
    const requestSizes: number[] = [];
    const sleepCalls: number[] = [];
    const logLines: string[] = [];
    let callCount = 0;

    const fakeVm: FileVM = {
      name: vmName,
      async ssh(command) {
        callCount += 1;
        const execBody = `ssh ${quote(vmName)} ${quote(command)}`;
        requestSizes.push(Buffer.byteLength(execBody, "utf8"));
        if (callCount === 2) {
          throw new ExeAPIError("ssh", 422, JSON.stringify({ error: "host is busy, try again in 1s" }));
        }
        if (callCount === 5) {
          throw new ExeAPIError("ssh", 422, "host is busy, try again in 1s");
        }
        return runShellCommand(command);
      },
    };

    await uploadBundle({
      vm: fakeVm,
      localFile,
      remoteFile,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      log: (line) => {
        logLines.push(line);
      },
    });

    expect(requestSizes.length).toBeGreaterThan(20);
    expect(Math.max(...requestSizes)).toBeLessThanOrEqual(EXEC_LIMIT_BYTES);
    expect(sleepCalls).toEqual([3000, 3000]);
    expect(logLines).toHaveLength(2);
    expect(sha256(readFileSync(remoteFile))).toBe(expectedHash);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("uploadBundle works through exedev client transport, enforces 64 KiB HTTP bodies, and retries HTTP 422", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "pol-agent-vm-http-"));
  try {
    const localFile = join(workDir, "small.tgz");
    writeFileSync(localFile, gzipSync(randomBytes(80_000)));

    const bodySizes: number[] = [];
    const sleepCalls: number[] = [];
    let attempts = 0;

    const fakeFetch: typeof globalThis.fetch = async (input, init) => {
      expect(String(input)).toBe("https://exe.dev/exec");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe("Bearer test-scoped-token");
      const body = typeof init?.body === "string" ? init.body : "";
      bodySizes.push(Buffer.byteLength(body, "utf8"));
      attempts += 1;
      if (attempts === 1) {
        return new Response(JSON.stringify({ error: "host is busy, try again in 90s" }), {
          status: 422,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response('{"exit_code":0}\n', {
        status: 200,
        headers: { "Content-Type": "application/x-ndjson" },
      });
    };

    await uploadBundle({
      token: "test-scoped-token",
      vmName: "pol-agent-base",
      localFile,
      remoteFile: "/tmp/stage/bundle.tgz",
      fetch: fakeFetch,
      sleep: async (ms) => {
        sleepCalls.push(ms);
      },
      log: () => {},
    });

    expect(bodySizes.length).toBeGreaterThan(2);
    expect(Math.max(...bodySizes)).toBeLessThanOrEqual(EXEC_LIMIT_BYTES);
    expect(sleepCalls).toEqual([65_000]);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("createRetryingVm does not retry non-422 errors and CLI fails cleanly without EXE_TOKEN", async () => {
  let calls = 0;
  const retrying = createRetryingVm(
    {
      name: "pol-agent-base",
      async ssh() {
        calls += 1;
        throw new ExeAPIError("ssh", 403, JSON.stringify({ error: "forbidden" }));
      },
    },
    {
      sleep: async () => {},
      log: () => {},
    },
  );
  await expect(retrying.ssh("true")).rejects.toThrow("403");
  expect(calls).toBe(1);

  const cli = spawnSync(process.execPath, [join(ROOT, "deploy/agent-vm/upload-bundle.mjs"), "pol-agent-base", "/tmp/a", "/tmp/b"], {
    env: { PATH: process.env.PATH ?? "" },
    encoding: "utf8",
  });
  expect(cli.status).toBe(1);
  expect(cli.stderr).toContain("EXE_TOKEN");
});
