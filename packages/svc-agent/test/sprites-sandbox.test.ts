import { expect, test } from "vitest";
import { flySpritesSandbox, parseSpritesExec, spritesScript } from "../src/sprites-sandbox.ts";

function fakeSprites(replies: Record<string, (body: unknown) => { status: number; text: string }>) {
  const calls: { method: string; path: string; body: unknown; auth: string | null }[] = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body, auth: new Headers(init?.headers).get("authorization") });
    const key = `${method} ${path.replace(/pol-[0-9a-f]{20}/, "{name}")}`;
    const reply = replies[key]?.(body) ?? { status: 404, text: "{}" };
    return new Response(reply.status === 204 ? null : reply.text, { status: reply.status });
  }) as typeof fetch;
  return { fetcher, calls };
}

const execOk = (stdout: string, exit = 0) => ({
  status: 200,
  text: [
    JSON.stringify({ type: "exec_status", status: "started" }),
    JSON.stringify({ type: "exec", exit_status: exit, stdout, stderr: "" }),
  ].join("\n"),
});

test("a session creates one sprite, denies all egress before running code, and deletes it on close", async () => {
  const sprites = fakeSprites({
    "POST /v1/sprites": () => ({ status: 201, text: "{}" }),
    "POST /v1/sprites/{name}/policy/network": () => ({ status: 200, text: "{}" }),
    "POST /v1/sprites/{name}/exec": () => execOk("ready\n"),
    "DELETE /v1/sprites/{name}": () => ({ status: 204, text: "" }),
  });
  const backend = flySpritesSandbox({ token: () => "tok", fetcher: sprites.fetcher });
  const first = await backend.exec({
    code: "echo ready",
    language: "sh",
    timeoutMs: 5_000,
    sessionId: "job_1",
    env: { A: "1", "bad key": "x" },
  });
  await backend.exec({ code: "true", language: "sh", timeoutMs: 5_000, sessionId: "job_1" });
  expect(first).toMatchObject({ stdout: "ready\n", exitCode: 0, sandboxId: backend.vmNameOf?.("job_1") });
  expect(sprites.calls.map((c) => `${c.method} ${c.path.replace(/pol-[0-9a-f]{20}/, "{name}")}`)).toEqual([
    "POST /v1/sprites",
    "POST /v1/sprites/{name}/policy/network",
    "POST /v1/sprites/{name}/exec",
    "POST /v1/sprites/{name}/exec",
  ]);
  expect(sprites.calls[1]?.body).toEqual({ rules: [{ domain: "*", action: "deny" }] });
  expect(sprites.calls[2]?.body).toMatchObject({ env: { A: "1" }, timeout_ms: 5_000, stream: false });
  expect(sprites.calls.every((c) => c.auth === "Bearer tok")).toBe(true);
  await backend.closeSession?.("job_1");
  expect(sprites.calls.at(-1)?.method).toBe("DELETE");
  expect(backend.hasSession?.("job_1")).toBe(false);
});

test("a one-off command gets its own sprite that is deleted afterwards, and missing tokens fail before any request", async () => {
  const sprites = fakeSprites({
    "POST /v1/sprites": () => ({ status: 201, text: "{}" }),
    "POST /v1/sprites/{name}/policy/network": () => ({ status: 200, text: "{}" }),
    "POST /v1/sprites/{name}/exec": () => execOk("4\n"),
    "DELETE /v1/sprites/{name}": () => ({ status: 204, text: "" }),
  });
  const once = flySpritesSandbox({ token: () => "tok", fetcher: sprites.fetcher });
  expect(await once.exec({ code: "console.log(2 + 2)", language: "js", timeoutMs: 1_000 })).toMatchObject({ stdout: "4\n", exitCode: 0 });
  expect(sprites.calls.at(-1)?.method).toBe("DELETE");
  const none = fakeSprites({});
  await expect(
    flySpritesSandbox({ token: () => undefined, fetcher: none.fetcher }).exec({
      code: "true",
      language: "sh",
      timeoutMs: 1_000,
      sessionId: "s",
    }),
  ).rejects.toThrow("No Sprites token is set.");
  expect(none.calls).toEqual([]);
});

test("exec results, timeouts and scripts are read from the documented stream", () => {
  expect(parseSpritesExec(execOk("hi").text)).toEqual({ stdout: "hi", stderr: "", exitCode: 0 });
  expect(
    parseSpritesExec(
      [
        JSON.stringify({ type: "stdout", data: "partial" }),
        JSON.stringify({ type: "error", error: { code: "exec_timeout", message: "Command timed out after 30 seconds." } }),
      ].join("\n"),
    ),
  ).toEqual({ stdout: "partial", stderr: "Command timed out after 30 seconds.\n", exitCode: 124, timedOut: true });
  expect(parseSpritesExec(JSON.stringify({ type: "exec", exit_status: 3, stdout: "aGk=", stderr: "", encoding: "base64" }))).toEqual({
    stdout: "hi",
    stderr: "",
    exitCode: 3,
  });
  const script = spritesScript({ code: "print('x')", language: "py" });
  expect(script).toMatch(
    /^mkdir -p \/workspace && cd '\/workspace' && printf %s 'cHJpbnQoJ3gnKQ==' \| base64 -d > \/tmp\/pol-run-[0-9a-f]{12}\.py && python3 /,
  );
});
