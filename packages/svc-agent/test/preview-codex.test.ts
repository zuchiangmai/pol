import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { previewCodex, previewGardenBot } from "../src/preview-codex.ts";

const site = "https://polis.exe.xyz";
const job = {
  asker: "qa",
  owner: "qa",
  payer: "qa",
  bot: "self-a",
  role: "general",
  profile: "assistant",
  plugins: ["garden"],
  uses: ["blobs"],
} as const;
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).reverse()) fn();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "gp-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const received: unknown[] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const buf of req) raw += buf;
    received.push(JSON.parse(raw));
    res.end(JSON.stringify({ text: "ok", tokens: 3, model: "gpt-6.3-astra", cut: false }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(join(dir, "model.sock"), resolve);
  });
  cleanup.push(() => server.close());
  const now = Date.now();
  const lease = (expires = now + 60_000) =>
    writeFileSync(join(dir, "scope.json"), JSON.stringify({ owner: "qa", bots: ["self-a", "self-b"], expires }), { mode: 0o600 });
  lease();
  return { dir, now, lease, received, server };
}

test("the host accepts only an active private local preview connection", async () => {
  const { dir, now, lease } = await setup();
  expect(previewCodex(site, dir)?.owner).toBe("qa");
  expect(previewCodex("https://example.org", dir)).toBeUndefined();
  expect(previewCodex(site + ".example.org", dir)).toBeUndefined();
  lease(now - 1);
  expect(previewCodex(site, dir)).toBeUndefined();
  lease(now + 86_400_000);
  expect(previewCodex(site, dir)).toBeUndefined();
  lease();
  chmodSync(dir, 0o755);
  expect(previewCodex(site, dir)).toBeUndefined();
  chmodSync(dir, 0o700);
  writeFileSync(join(dir, "scope.json"), "{}");
  expect(previewCodex(site, dir)).toBeUndefined();
});

test("only the allow-listed owner's own offline Garden conversation is eligible", async () => {
  const { dir } = await setup();
  const link = previewCodex(site, dir);
  if (!link) throw Error("Expected link");
  expect(previewGardenBot(link, job)).toBe("self-a");
  for (const change of [
    { owner: "other" },
    { asker: "other" },
    { payer: "other" },
    { bot: "other" },
    { cap: "grant" },
    { holder: "delegate" },
    { uses: ["web"] as const },
    { plugins: [] },
    { role: "editor" as const },
    { profile: "writing" as const },
    { queuedRoutine: true },
  ])
    expect(previewGardenBot(link, { ...job, ...change })).toBeUndefined();
});

test("only model inputs cross the private socket, including both review images", async () => {
  const { dir, received, server } = await setup();
  const link = previewCodex(site, dir);
  if (!link) throw Error("Expected link");
  const data = {
    messages: [{ role: "user" as const, content: "review", images: ["desktop", "phone"] }],
    think: true,
    maxTokens: 1400,
    slot: "vision" as const,
  };
  const req = { ...data, user: "internal", sessionId: "private" };
  const answer = await link.complete("self-a", req);
  expect(answer.text).toBe("ok");
  expect(received).toEqual([{ bot: "self-a", ...data }]);
  await expect(link.complete("other", req)).rejects.toThrow();
  await expect(link.complete("self-a", { ...req, signal: AbortSignal.abort() })).rejects.toThrow();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  expect(previewCodex(site, dir)).toBeUndefined();
  await expect(link.complete("self-a", req)).rejects.toThrow();
  expect(received).toHaveLength(1);
});
