import { createVolatile, updateVolatile } from "cordis";
import { expect, test } from "vitest";
import { buildIronProxyEnv, type ExeEgressPolicy, exeDevSandbox, isBlockedHost, parseProxyTokens } from "../src/sandbox.ts";

test("iron-proxy helpers block SSRF hosts, parse proxy tokens, and build sanitized env", () => {
  expect(isBlockedHost("127.0.0.1")).toBe(true);
  expect(isBlockedHost("localhost")).toBe(true);
  expect(isBlockedHost("169.254.169.254")).toBe(true);
  expect(isBlockedHost("10.0.0.5")).toBe(true);
  expect(isBlockedHost("192.168.1.2")).toBe(true);
  expect(isBlockedHost("::1")).toBe(true);
  expect(isBlockedHost("api.github.com")).toBe(false);

  expect(parseProxyTokens('{"GITHUB_TOKEN":"iron_tok_placeholder"}')).toEqual({
    GITHUB_TOKEN: "iron_tok_placeholder",
  });
  expect(() => parseProxyTokens('{"bad-key":"v"}')).toThrow(/invalid iron-proxy token env key/);

  const env = buildIronProxyEnv({
    proxyUrl: "http://iron-proxy.internal:8080",
    caFile: "/etc/ssl/iron-proxy-ca.pem",
    proxyTokens: { GITHUB_TOKEN: "iron_tok_placeholder" },
    allowHosts: ["api.github.com"],
  });
  expect(env).toEqual({
    HTTP_PROXY: "http://iron-proxy.internal:8080",
    HTTPS_PROXY: "http://iron-proxy.internal:8080",
    ALL_PROXY: "http://iron-proxy.internal:8080",
    NO_PROXY: "169.254.169.254,localhost,127.0.0.1",
    NODE_EXTRA_CA_CERTS: "/etc/ssl/iron-proxy-ca.pem",
    SSL_CERT_FILE: "/etc/ssl/iron-proxy-ca.pem",
    GITHUB_TOKEN: "iron_tok_placeholder",
  });

  expect(() => buildIronProxyEnv({ allowHosts: ["169.254.169.254"] })).toThrow(/blocked iron-proxy allowlist host/);
});

test("exeDevSandbox creates ephemeral VM with volatile egress, passes --egress=none when none, injects iron-proxy env, and removes VM", async () => {
  const calls: Array<{ readonly url: string; readonly auth: string | null; readonly body: string }> = [];
  const egress = createVolatile<ExeEgressPolicy>("integrations");

  const fetcher: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, auth: headers.get("authorization"), body });
    if (body.startsWith("new --sandbox")) {
      return new Response("created\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("ssh ")) {
      return new Response("hello-from-kvm\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    return new Response("removed\n", { status: 200, headers: { "x-exe-exit": "0" } });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_test_token",
    image: "exeuntu",
    egress,
    integrations: ["github-proxy"],
    ironProxy: {
      proxyUrl: "http://proxy.local:8080",
      caFile: "/etc/iron-ca.pem",
      proxyTokens: { API_TOKEN: "iron_placeholder_123" },
    },
    fetcher,
  });

  const res = await sandbox.exec({
    language: "js",
    code: "console.log('hello-from-kvm')",
    timeoutMs: 5_000,
  });

  expect(res.exitCode).toBe(0);
  expect(res.stdout).toBe("hello-from-kvm\n");
  expect(calls.length).toBe(3);
  expect(calls[0]?.auth).toBe("Bearer exe1_test_token");
  expect(calls[0]?.body).toContain("--sandbox");
  expect(calls[0]?.body).toContain("--egress=integrations");
  expect(calls[0]?.body).toContain("--integration=github-proxy");
  expect(calls[1]?.body).toContain("HTTPS_PROXY=");
  expect(calls[1]?.body).toContain("http://proxy.local:8080");
  expect(calls[1]?.body).toContain("API_TOKEN=");
  expect(calls[1]?.body).toContain("iron_placeholder_123");
  expect(calls[1]?.body).toContain("node /tmp/run.mjs");
  expect(calls[2]?.body).toMatch(/^rm pol-sbx-/);

  updateVolatile(egress, createVolatile<ExeEgressPolicy>("none"));
  calls.length = 0;
  await sandbox.exec({ language: "sh", code: "echo hi", timeoutMs: 5_000 });
  expect(calls[0]?.body).toContain("--no-email");
  expect(calls[0]?.body).toContain("--egress=none");
  expect(calls[0]?.body).not.toContain("--egress=integrations");
  expect(calls[0]?.body).not.toContain("--integration=");

  updateVolatile(egress, createVolatile<ExeEgressPolicy>("all"));
  calls.length = 0;
  await sandbox.exec({ language: "sh", code: "echo all", timeoutMs: 5_000 });
  expect(calls[0]?.body).toContain("--egress=all");
});

test("exeDevSandbox decodes application/x-ndjson stdout, stderr, exit_code, and attaches exe.dev integrations", async () => {
  const calls: Array<{ readonly body: string; readonly accept: string | null }> = [];
  const fetcher: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ body, accept: headers.get("accept") });
    if (body.startsWith("new ")) {
      return new Response(`${JSON.stringify({ exit_code: 0 })}\n`, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    }
    if (body.startsWith("ssh ")) {
      const ndjson = [
        JSON.stringify({ stdout: Buffer.from("ok-out\n").toString("base64") }),
        "",
        JSON.stringify({ stderr: Buffer.from("warn-err\n").toString("base64") }),
        JSON.stringify({ exit_code: 7 }),
      ].join("\n");
      return new Response(ndjson, {
        status: 200,
        headers: { "content-type": "application/x-ndjson" },
      });
    }
    return new Response(`${JSON.stringify({ exit_code: 0 })}\n`, {
      status: 200,
      headers: { "content-type": "application/x-ndjson" },
    });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_ndjson_token",
    image: "exeuntu",
    egress: "integrations",
    standalone: false,
    integrations: ["weather-api", "github-proxy"],
    fetcher,
  });

  const res = await sandbox.exec({ language: "sh", code: "exit 7", timeoutMs: 5_000 });
  expect(calls[0]?.accept).toBe("application/x-ndjson");
  expect(calls[0]?.body).not.toContain("--sandbox");
  expect(calls[0]?.body).toContain("--no-email");
  expect(calls[0]?.body).toContain("--integration=weather-api");
  expect(calls[0]?.body).toContain("--integration=github-proxy");
  expect(res.stdout).toBe("ok-out\n");
  expect(res.stderr).toBe("warn-err\n");
  expect(res.exitCode).toBe(7);
});

test("exeDevSandbox cleans up VM on timeout and reports cleanup errors via onCleanupError", async () => {
  const removed: string[] = [];
  const cleanupErrors: Array<{ readonly vmName: string; readonly message: string }> = [];
  let failRm = false;

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.startsWith("new --sandbox")) {
      return new Response("ok", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("rm ")) {
      removed.push(body);
      if (failRm) {
        return new Response("rm failed on backend", { status: 500, headers: { "x-exe-exit": "1" } });
      }
      return new Response("ok", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (failRm) {
      return new Response("done\n", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
  };

  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_test_token",
    image: "exeuntu",
    egress: "integrations",
    fetcher,
    onCleanupError: (vmName, err) => {
      cleanupErrors.push({ vmName, message: err instanceof Error ? err.message : String(err) });
    },
  });

  const res = await sandbox.exec({ language: "py", code: "while True: pass", timeoutMs: 40 });
  expect(res.timedOut).toBe(true);
  expect(res.exitCode).toBe(124);
  expect(removed.length).toBe(1);
  expect(cleanupErrors.length).toBe(0);

  failRm = true;
  const okRes = await sandbox.exec({ language: "sh", code: "echo ok", timeoutMs: 5_000 });
  expect(okRes.exitCode).toBe(0);
  expect(cleanupErrors.length).toBe(1);
  expect(cleanupErrors[0]?.vmName).toMatch(/^pol-sbx-/);
  expect(cleanupErrors[0]?.message).toContain("exe.dev rm failed");
});

test("exeDevSandbox deduplicates concurrent session boots, evicts LRU sessions at maxSessions, expires idle TTL, and disposes", async () => {
  const created: string[] = [];
  const removed: string[] = [];

  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.startsWith("new ")) {
      const m = /--name\s+([a-z0-9-]+)/i.exec(body);
      const vm = m?.[1] ?? "unknown";
      created.push(vm);
      await new Promise((r) => setTimeout(r, 15));
      return new Response("created", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("rm ")) {
      removed.push(body.slice(3).trim());
      return new Response("removed", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    return new Response("ran\n", { status: 200, headers: { "x-exe-exit": "0" } });
  };

  let ttlMs = 5_000;
  const sandbox = exeDevSandbox({
    baseUrl: "https://exe.dev",
    token: "exe1_session_token",
    image: "exeuntu",
    egress: "none",
    maxSessions: 2,
    sessionIdleTtlMs: () => ttlMs,
    fetcher,
  });

  const [r1, r2] = await Promise.all([
    sandbox.exec({ language: "sh", code: "echo 1", timeoutMs: 5_000, sessionId: "job-1" }),
    sandbox.exec({ language: "sh", code: "echo 2", timeoutMs: 5_000, sessionId: "job-1" }),
  ]);
  expect(created.length).toBe(1);
  expect(r1.sandboxId).toBe(created[0]);
  expect(r2.sandboxId).toBe(created[0]);
  expect(removed.length).toBe(0);

  await new Promise((r) => setTimeout(r, 5));
  const rJob2 = await sandbox.exec({ language: "sh", code: "echo a", timeoutMs: 5_000, sessionId: "job-2" });
  expect(created.length).toBe(2);
  expect(rJob2.sandboxId).toBe(created[1]);
  expect(removed.length).toBe(0);

  await new Promise((r) => setTimeout(r, 5));
  await sandbox.exec({ language: "sh", code: "echo touch", timeoutMs: 5_000, sessionId: "job-1" });

  await new Promise((r) => setTimeout(r, 5));
  const rJob3 = await sandbox.exec({ language: "sh", code: "echo b", timeoutMs: 5_000, sessionId: "job-3" });
  expect(created.length).toBe(3);
  expect(rJob3.sandboxId).toBe(created[2]);
  expect(removed).toEqual([created[1]]);

  await sandbox.closeSession?.("job-1");
  expect(removed).toEqual([created[1], created[0]]);

  ttlMs = 45;
  await sandbox.exec({ language: "sh", code: "echo reset-ttl", timeoutMs: 5_000, sessionId: "job-3" });
  await new Promise((r) => setTimeout(r, 90));
  expect(removed).toEqual([created[1], created[0], created[2]]);

  ttlMs = 10_000;
  const rJob4 = await sandbox.exec({ language: "sh", code: "echo d", timeoutMs: 5_000, sessionId: "job-4" });
  expect(rJob4.sandboxId).toBe(created[3]);
  await sandbox.dispose?.();
  expect(removed).toEqual([created[1], created[0], created[2], created[3]]);
});
