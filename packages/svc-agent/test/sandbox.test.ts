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

test("exeDevSandbox creates ephemeral VM with volatile egress, injects iron-proxy env, and always removes VM", async () => {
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
  expect(calls[0]?.body).toContain("--egress=integrations");
  expect(calls[0]?.body).not.toContain("--integration=");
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

test("exeDevSandbox cleans up VM even when execution times out", async () => {
  const removed: string[] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (body.startsWith("new --sandbox")) {
      return new Response("ok", { status: 200, headers: { "x-exe-exit": "0" } });
    }
    if (body.startsWith("rm ")) {
      removed.push(body);
      return new Response("ok", { status: 200, headers: { "x-exe-exit": "0" } });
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
  });

  const res = await sandbox.exec({ language: "py", code: "while True: pass", timeoutMs: 40 });
  expect(res.timedOut).toBe(true);
  expect(res.exitCode).toBe(124);
  expect(removed.length).toBe(1);
});
