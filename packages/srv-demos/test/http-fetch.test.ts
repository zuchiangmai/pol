import type { PinnedAnswer, requestPinned } from "@pol/public-net";
import { describe, expect, it } from "vitest";
import { type HttpFetchNet, httpFetch } from "../src/index.ts";
import { call, openServer, say, shownTexts } from "./support.ts";

interface Sent {
  readonly url: string;
  readonly address: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
}

function fakeNet(
  answers: Readonly<Record<string, Partial<PinnedAnswer> & { text?: string }>>,
  names: Readonly<Record<string, string>> = {},
) {
  const sent: Sent[] = [];
  const request: typeof requestPinned = async (url, address, opts) => {
    sent.push({ url: url.toString(), address: address.address, method: opts.method ?? "GET", headers: opts.headers });
    const { text = "", ...answer } = answers[url.toString()] ?? { status: 404 };
    return { status: 200, type: "text/plain", bytes: new TextEncoder().encode(text), ...answer };
  };
  const net: HttpFetchNet = { lookup: async (host) => [{ address: names[host] ?? "1.1.1.1", family: 4 }], request };
  return { net, sent };
}

describe("http_fetch", () => {
  it("refuses every address inside, however it is written, and plain http", async () => {
    const { net, sent } = fakeNet({}, { "inside.example.org": "10.0.0.8" });
    const urls = [
      "https://127.0.0.1/",
      "https://127.0.0.2/",
      "https://2130706433/",
      "https://0.0.0.0/",
      "https://[::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://169.254.169.254/latest/meta-data",
      "https://169.254.170.2/",
      "https://100.100.1.1/",
      "https://localhost./",
      "https://metadata.google.internal/",
      "https://inside.example.org/",
    ];
    for (const url of urls) await expect(httpFetch({ url }, net), url).rejects.toThrow("not on the public internet");
    await expect(httpFetch({ url: "http://example.org/" }, net)).rejects.toThrow("Only https://");
    await expect(httpFetch({ url: "https://alice:pw@example.org/" }, net)).rejects.toThrow("secretEnvName");
    expect(sent).toEqual([]);
  });

  it("checks every redirect, and leaves the key behind when it changes origin", async () => {
    const { net, sent } = fakeNet(
      {
        "https://api.example.org/a": { status: 302, location: "/b" },
        "https://api.example.org/b": { status: 307, location: "https://files.example.net/c" },
        "https://files.example.net/c": { text: "done" },
        "https://api.example.org/in": { status: 302, location: "https://inside.example.org/" },
        "https://api.example.org/plain": { status: 302, location: "http://example.net/" },
        "https://api.example.org/loop": { status: 302, location: "/loop" },
      },
      { "inside.example.org": "10.0.0.8" },
    );
    const headers = { Authorization: "Bearer key", Host: "evil.example" };
    expect(await httpFetch({ url: "https://api.example.org/a", headers }, net)).toMatchObject({ status: 200, text: "done" });
    expect(sent.map((each) => [each.url, each.headers.authorization])).toEqual([
      ["https://api.example.org/a", "Bearer key"],
      ["https://api.example.org/b", "Bearer key"],
      ["https://files.example.net/c", undefined],
    ]);
    expect(sent.every((each) => each.headers.host === undefined)).toBe(true);
    await expect(httpFetch({ url: "https://api.example.org/in" }, net)).rejects.toThrow("not on the public internet");
    await expect(httpFetch({ url: "https://api.example.org/plain" }, net)).rejects.toThrow("Only https://");
    await expect(httpFetch({ url: "https://api.example.org/loop" }, net)).rejects.toThrow("Too many redirects");
  });

  it("does not send a write again to where it was redirected", async () => {
    const { net, sent } = fakeNet({ "https://api.example.org/new": { status: 307, location: "https://api.example.org/other" } });
    const answer = await httpFetch({ url: "https://api.example.org/new", method: "post", body: "{}" }, net);
    expect(answer).toMatchObject({ status: 307, text: "Redirects to https://api.example.org/other\n" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe("POST");
  });

  it("sends a key the Bot was given, hides it in the answer, and never sends the Bot's own signing key", async () => {
    const { net, sent } = fakeNet({ "https://api.example.org/me": { text: "you sent abcd-efgh-ijkl" } });
    const server = await openServer(
      (seen) => {
        if (seen.last.role === "toolResult") return say(seen.last.text);
        const secretEnvName = seen.last.text.includes("signing") ? "__agent_ed25519_secret__" : "API_KEY";
        const args = JSON.stringify({ url: "https://api.example.org/me", secretEnvName });
        return call("codemode", { code: `return await http_fetch(${args});` });
      },
      { httpNet: net },
    );
    server.engine.vault.putSecret("alice", "demos", "API_KEY", "abcd-efgh-ijkl");
    server.bots.get({ ownerId: "alice", botId: "demos" });
    expect(server.engine.vault.getSecret("alice", "demos", "__agent_ed25519_secret__")).toBeTruthy();

    const { threadId } = await server.threads.send({ ownerId: "alice", text: "Use the key." });
    await server.waitForThreadIdle(threadId);
    expect(sent.map((each) => each.headers.authorization)).toEqual(["Bearer abcd-efgh-ijkl"]);
    const first = (await shownTexts(server, threadId)).at(-1) ?? "";
    expect(first).toContain("you sent [redacted]");
    expect(first).not.toContain("abcd-efgh-ijkl");

    await server.threads.send({ ownerId: "alice", threadId, text: "Use the signing key." });
    await server.waitForThreadIdle(threadId);
    expect(sent).toHaveLength(1);
    expect((await shownTexts(server, threadId)).at(-1)).toContain("is not configured for this Bot");
  });
});
