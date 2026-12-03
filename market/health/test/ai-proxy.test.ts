import { expect, it, vi } from "vitest";

vi.mock("@pol/health-kit/backend", () => ({ HEALTH_BACKEND: "https://health.example", HEALTH_ATT_KEYS: {} }));

it("asks NVIDIA through whichever backend the page uses", async () => {
  const { PHALA } = await import("../src/client/lib/ai/trust.ts");
  expect(PHALA.nrasProxy).toBe("https://health.example/h/1/nras/gpu");
});
