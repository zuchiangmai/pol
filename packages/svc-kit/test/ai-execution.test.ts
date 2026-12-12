import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import {
  CityServiceHub,
  callOpenAiCompatible,
  defaultCityRoutes,
  memoryLimits,
  ProviderError,
  Quota,
  QuotaLedger,
  runBillable,
} from "../src/index.ts";

const payer = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const city = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
function fixture(amount = 1_000_000) {
  const root = mkdtempSync(join(tmpdir(), "pol-execution-"));
  const ledger = new QuotaLedger(join(root, "quota.db"));
  onTestFinished(() => {
    ledger.close();
    rmSync(root, { recursive: true, force: true });
  });
  const ai = new Quota({ ledger, limits: memoryLimits(), ai: { city, aliases: () => new Map(), roles: () => ["resident"] } }).ai;
  if (!ai) throw new Error("Missing ledger");
  ai.configure({ by: city, key: payer, amount, revision: 0 });
  const billing = { ledger: ai, payer, service: "agent", purpose: "translate", task: "article-3" };
  const bodies: string[] = [];
  const responses: Response[] = [];
  const held: number[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    if (!String(input).match(/chat\/completions|\/messages/)) return Response.json({});
    bodies.push(String(init?.body));
    held.push(ai.balance(payer).held);
    const next = responses.shift();
    if (!next) throw new Error("interrupted");
    return next;
  };
  const hub = new CityServiceHub({
    root,
    city,
    env: { DEEPSEEK_API_KEY: "demo", OPENROUTER_API_KEY: "demo", ANTHROPIC_API_KEY: "demo" },
    fetcher,
  });
  hub.saveRoutes({
    ...defaultCityRoutes(),
    ai: {
      main: { provider: "deepseek", model: "deepseek-flash" },
      fallbacks: [{ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", zdr: true }],
    },
  });
  const req = { billing, maxTokens: 256, messages: [{ role: "user", content: "shorten this" }] };
  return { hub, bodies, held, responses, billing, ai, req, root, fetcher };
}
test("an interrupted attempt stays accountable, blocks an unaffordable follow-up and can be reconciled", async () => {
  const { billing, ai } = fixture(100);
  const quote = { ceiling: 80, provider: "demo", price: "per-image:80" };
  let sent = 0;
  const send = () =>
    runBillable(
      billing,
      quote,
      async () => {
        sent++;
        throw new ProviderError("demo", 0);
      },
      () => undefined,
    );
  await expect(send()).rejects.toBeInstanceOf(ProviderError);
  expect(ai.balance(payer)).toMatchObject({ held: 0, pending: 80, available: 20 });
  await expect(send()).rejects.toMatchObject({ word: "full" });
  expect(sent).toBe(1);
  const attempt = ai.history(payer).items[0];
  if (!attempt) throw new Error("Missing attempt");
  ai.settle(attempt.id, { source: "reconciled", receipt: "supplier-receipt", cost: 41 });
  expect(ai.balance(payer)).toMatchObject({ held: 0, pending: 0, available: 59, spent: 41 });
});
